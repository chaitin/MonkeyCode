/**
 * [INPUT]: 依赖引擎、能力连接、上报服务及会话存储中的父元数据。
 * [OUTPUT]: 提供单轮临时会话执行与释放；创建和开轮共用补父登记，开轮明确临时日志归属；保留配置的服务名及模型命名空间。
 * [POS]: 设计任务的隐式子会话；不进入普通会话列表。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// 一次性会话（docs/RUNTIME-ARCHITECTURE.md 4.5）：session/new 带 _meta.runOnce。
// 不写会话记录、不进 session/list；只跑一轮，轮次结束即在引擎里删除；session/update 只发给创建它的连接。

const oneShotTurnTimeout = 10 * time.Minute

type oneShot struct {
	info      *store.SessionInfo
	resources *engine.ResourceSnapshot
	servers   map[string]string
	client    Client
	streamed  string
	started   bool
	finish    func(info *engine.TurnStopped)
}

// OneShots 管理一次性会话。
type OneShots struct {
	reporting *reporting.Service
	store     *store.Store
	mu        sync.Mutex
	engine    *engine.OhMyAgent
	log       func(string)
	sessions  map[string]*oneShot
}

func newOneShots(e *engine.OhMyAgent, log func(string)) *OneShots {
	o := &OneShots{engine: e, log: log, sessions: map[string]*oneShot{}}
	handlers := e.Handlers()
	handlers.ResourcesChanged = append(handlers.ResourcesChanged, o.onResourcesChanged)
	handlers.Event = append(handlers.Event, o.onEvent)
	handlers.TurnStopped = append(handlers.TurnStopped, func(info *engine.TurnStopped) {
		o.mu.Lock()
		session := o.sessions[info.SessionID]
		var finish func(*engine.TurnStopped)
		if session != nil {
			finish = session.finish
		}
		o.mu.Unlock()
		if finish != nil {
			if err := o.reporting.Finish(info.SessionID, info); err != nil {
				o.log("run-once report: " + err.Error())
			}
			finish(info)
		}
	})
	handlers.Exit = append(handlers.Exit, func(int) {
		o.mu.Lock()
		sessions := o.sessions
		o.sessions = map[string]*oneShot{}
		o.mu.Unlock()
		for id, session := range sessions {
			info := &engine.TurnStopped{SessionID: id, StopReason: "interrupted", Error: "engine exited"}
			o.finishReporting(id, info)
			if session.finish != nil {
				session.finish(info)
			}
		}
	})
	return o
}

func (o *OneShots) onResourcesChanged(id string, snapshot *engine.ResourceSnapshot) {
	o.mu.Lock()
	defer o.mu.Unlock()
	session := o.sessions[id]
	if session == nil || snapshot == nil {
		return
	}
	if session.resources == nil || session.resources.StateVersion < snapshot.StateVersion {
		session.resources = snapshot
	}
	if err := o.reporting.DiscoverTools(id, session.resources, session.servers); err != nil {
		o.log("run-once tool discovery: " + err.Error())
	}
}

// Has 判断 id 是不是一次性会话。
func (o *OneShots) Has(id string) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	_, ok := o.sessions[id]
	return ok
}

// create 在引擎里建会话并登记创建者。
func (o *OneShots) create(ctx context.Context, params engine.CreateSessionParams, client Client) (string, error) {
	created, err := o.engine.CreateSession(ctx, params)
	if err != nil {
		return "", err
	}
	o.mu.Lock()
	o.sessions[created.SessionID] = &oneShot{client: client, resources: created.Resources, servers: serverKeysOf(params.ResourceConfig)}
	o.mu.Unlock()
	return created.SessionID, nil
}

// prompt 跑唯一的一轮；结束后（无论成败）删除引擎里的会话。
func (o *OneShots) prompt(ctx context.Context, id, message string, client Client) (*PromptResponse, error) {
	o.mu.Lock()
	session := o.sessions[id]
	if session == nil {
		o.mu.Unlock()
		return nil, jsonrpc.ResourceNotFound(id)
	}
	if session.started {
		o.mu.Unlock()
		return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": "run_once_session_used"}}
	}
	if session.info != nil {
		if err := registerReportSession(o.reporting, o.store, session.info, true); err != nil {
			o.mu.Unlock()
			return nil, err
		}
		if err := o.reporting.Begin(reporting.Begin{Info: session.info, Transient: true, Resources: session.resources, Servers: session.servers, Input: reporting.Input{Kind: "agent"}}); err != nil {
			o.mu.Unlock()
			return nil, err
		}
	}
	session.started = true
	session.client = client
	done := make(chan *engine.TurnStopped, 1)
	var finishOnce sync.Once
	session.finish = func(info *engine.TurnStopped) { finishOnce.Do(func() { done <- info }) }
	o.mu.Unlock()
	defer o.release(ctx, id)
	sendErr := make(chan error, 1)
	go func() { sendErr <- o.engine.SendMessage(ctx, id, message) }()
	var stopped *engine.TurnStopped
	select {
	case stopped = <-done:
	case err := <-sendErr:
		if err != nil {
			return nil, err
		}
		select {
		case stopped = <-done:
		case <-time.After(oneShotTurnTimeout):
			return nil, errors.New("run_once_timeout")
		}
	case <-time.After(oneShotTurnTimeout):
		return nil, errors.New("run_once_timeout")
	}
	if stopped.StopReason == "error" {
		message := stopped.Error
		if message == "" {
			message = "run_once_failed"
		}
		return nil, errors.New(message)
	}
	reason := "end_turn"
	switch stopped.StopReason {
	case "interrupted":
		reason = "cancelled"
	case "max_turns":
		reason = "max_turn_requests"
	case "output_limit":
		reason = "max_tokens"
	}
	return &PromptResponse{StopReason: reason}, nil
}

// releaseOrphans：创建它的连接断开，还没跑或正在跑的一并收掉。
func (o *OneShots) releaseOrphans(alive func(client Client) bool) {
	o.mu.Lock()
	var orphans []string
	for id, session := range o.sessions {
		if !alive(session.client) {
			orphans = append(orphans, id)
			if session.finish != nil {
				session.finish(&engine.TurnStopped{SessionID: id, StopReason: "interrupted", Error: "client disconnected"})
			}
		}
	}
	o.mu.Unlock()
	for _, id := range orphans {
		go func(id string) {
			_, _ = o.engine.Cancel(context.Background(), id)
			o.release(context.Background(), id)
		}(id)
	}
}

func (o *OneShots) cancel(ctx context.Context, id string) {
	_, _ = o.engine.Cancel(ctx, id)
}

// release：创建它的连接断开、或调用方放弃，不再需要它。
func (o *OneShots) release(ctx context.Context, id string) {
	o.mu.Lock()
	session := o.sessions[id]
	delete(o.sessions, id)
	o.mu.Unlock()
	if session == nil {
		return
	}
	info := &engine.TurnStopped{SessionID: id, StopReason: "interrupted"}
	o.finishReporting(id, info)
	if session.finish != nil {
		session.finish(info)
	}
	deleted, err := o.engine.DeleteSession(ctx, id)
	if err != nil || !deleted {
		if err := o.engine.DestroySession(ctx, id); err != nil {
			o.log("run-once session " + id + " not destroyed: " + err.Error())
		}
	}
}

func (o *OneShots) onEvent(ev *engine.Event) {
	o.mu.Lock()
	session := o.sessions[ev.SessionID]
	o.mu.Unlock()
	if session == nil || ev.Type == "user_message" {
		return
	}
	outcome := translateEngineEvent(ev, &eventSession{id: ev.SessionID, streamed: &session.streamed, updatedAt: time.Now().UTC().Format("2006-01-02T15:04:05.000Z")}, func(string) *store.ToolCall { return nil })
	for _, update := range outcome.Updates {
		session.client.Notify("session/update", map[string]any{"sessionId": ev.SessionID, "update": update})
	}
}

func (o *OneShots) attachReporting(id string, info *store.SessionInfo) error {
	if err := registerReportSession(o.reporting, o.store, info, true); err != nil {
		return err
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if entry := o.sessions[id]; entry != nil {
		entry.info = info
	}
	return nil
}

// finishReporting 不依赖会话仍在内存表中；引擎退出与正常释放使用同一收尾路径。
func (o *OneShots) finishReporting(id string, info *engine.TurnStopped) {
	if err := o.reporting.Finish(id, info); err != nil {
		o.log("run-once report: " + err.Error())
	}
	if err := o.reporting.Deleted(id); err != nil {
		o.log("run-once report delete: " + err.Error())
	}
}
func (o *OneShots) closeAll(ctx context.Context) {
	o.mu.Lock()
	ids := make([]string, 0, len(o.sessions))
	for id := range o.sessions {
		ids = append(ids, id)
	}
	o.mu.Unlock()
	var tasks sync.WaitGroup
	for _, id := range ids {
		tasks.Add(1)
		go func(id string) { defer tasks.Done(); o.release(ctx, id) }(id)
	}
	tasks.Wait()
}
