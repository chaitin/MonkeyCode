/**
 * [INPUT]: 依赖引擎、会话存储、资源目录与上报服务。
 * [OUTPUT]: 提供会话创建、输入调度、取消及收尾。
 * [POS]: 会话生命周期入口；目录由引擎创建，上报复用引擎返回的 ID。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
	"github.com/chaitin/MonkeyAI/runtime/internal/wtf8"
)

// Manager 是会话生命周期的管理器。内存状态由 mu 保护；任何引擎调用与客户端请求都在锁外进行。

// Modes 是会话的权限模式。
var Modes = []map[string]any{
	{"id": "auto", "name": "自动", "description": "普通操作自动放行，越界和危险操作询问"},
	{"id": "default", "name": "逐项审批", "description": "每个有副作用的操作都询问"},
	{"id": "plan", "name": "只读", "description": "只读分析，拒绝所有写操作"},
	{"id": "bypassPermissions", "name": "免审批", "description": "跳过所有检查，谨慎使用"},
}

var permissionOptions = []map[string]any{
	{"optionId": "allow", "kind": "allow_once", "name": "允许一次"},
	{"optionId": "allow_always", "kind": "allow_always", "name": "总是允许"},
	{"optionId": "reject", "kind": "reject_once", "name": "拒绝"},
}

func knownMode(mode string) bool {
	for _, item := range Modes {
		if item["id"] == mode {
			return true
		}
	}
	return false
}

// ModeState 是 ACP 的模式状态。
func ModeState(mode string) map[string]any {
	return map[string]any{"currentModeId": mode, "availableModes": Modes}
}

// Deps 是管理器的依赖。
type Deps struct {
	Reporting    *reporting.Service
	Engine       *engine.OhMyAgent
	Store        *store.Store
	Library      *Library
	Models       *models.Registry
	Local        *store.LocalConfig
	ProfileDir   string
	Clients      *Registry
	APIKey       func() string
	Log          func(line string)
	EnsureEngine func(ctx context.Context) error
	Closing      func() bool
	// Capabilities 把在线能力装进会话；为空时没有能力系统
	Capabilities *Capabilities
	// Resources 是账号资源目录（没登录时为 nil）；SyncCatalogs 立即同步一次服务端目录；ModelsCatalog 给出模型清单与目录是否就绪
	Resources     *resourcesync.ResourceSync
	SyncCatalogs  func(ctx context.Context)
	ModelsCatalog func() ([]CatalogResource, bool)
}

// Manager 管理内存里的会话。
type Manager struct {
	deps      Deps
	mu        sync.Mutex
	sessions  map[string]*LiveSession
	approvals *ApprovalQueue
	resources *Resources
	oneShots  *OneShots
	// toolSummaries 是工具小结展示开关的缓存
	toolSummaries  *bool
	restartPending bool
}

// NewManager 建管理器并挂上引擎事件。
func NewManager(deps Deps) *Manager {
	m := &Manager{deps: deps, sessions: map[string]*LiveSession{}}
	m.approvals = NewApprovalQueue(ApprovalDeps{
		Pick:   deps.Clients.Pick,
		Alive:  deps.Clients.Alive,
		Exists: func(id string) bool { info, _ := deps.Store.Get(id); return info != nil },
		Flush:  deps.Store.Flush,
		RespondPermission: func(ctx context.Context, requestID string, approved, remember bool) error {
			return deps.Engine.RespondPermission(ctx, requestID, approved, remember)
		},
		RespondQuestion: func(ctx context.Context, requestID string, answers []json.RawMessage, cancelled bool) error {
			return deps.Engine.RespondQuestion(ctx, requestID, answers, cancelled)
		},
		Log: deps.Log,
	})
	m.resources = newResources(resourcesDeps{
		engine:     deps.Engine,
		library:    deps.Library,
		local:      deps.Local,
		profileDir: deps.ProfileDir,
		closing:    deps.Closing,
		current:    func(s *LiveSession) bool { return m.sessions[s.stored.ID] == s },
		find:       func(id string) *LiveSession { return m.sessions[id] },
		active: func() []*LiveSession {
			m.mu.Lock()
			defer m.mu.Unlock()
			var out []*LiveSession
			for _, s := range m.sessions {
				if isActive(s) {
					out = append(out, s)
				}
			}
			return out
		},
		writeState:    func(s *LiveSession, patch store.StatePatch) { m.writeState(s, patch, false) },
		broadcast:     deps.Clients.Broadcast,
		log:           deps.Log,
		apiKey:        deps.APIKey,
		capabilities:  deps.Capabilities,
		resources:     deps.Resources,
		syncCatalogs:  deps.SyncCatalogs,
		modelsCatalog: deps.ModelsCatalog,
		supportsImages: func(s *LiveSession) bool {
			configuration, err := m.sessionConfig(s.stored.Model, s.stored.Thinking)
			return err == nil && configuration.ModelConfig.SupportsImages != nil && *configuration.ModelConfig.SupportsImages
		},
		lock:   func() { m.mu.Lock() },
		unlock: func() { m.mu.Unlock() },
	})
	m.oneShots = newOneShots(deps.Engine, deps.Log)
	m.oneShots.reporting = deps.Reporting
	m.bindEngine()
	return m
}

// Resources 是会话资源协调器。
func (m *Manager) Resources() *Resources { return m.resources }

func (m *Manager) log(line string) { m.deps.Log(line) }

// ---------- 查询 ----------

// Find 返回内存里的会话。
func (m *Manager) Find(id string) *LiveSession {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessions[id]
}

// Status 是诊断视图。
func (m *Manager) Status() []map[string]any {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []map[string]any{}
	for _, s := range m.sessions {
		out = append(out, map[string]any{"id": s.stored.ID, "status": s.stored.Status, "phase": string(s.phase), "engineActive": isActive(s)})
	}
	return out
}

// HasRunning 是正在跑的会话数。
func (m *Manager) HasRunning() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	count := 0
	for _, s := range m.sessions {
		if s.turn != nil || s.submission != nil || s.stored.Status == "running" {
			count++
		}
	}
	return count
}

// OnClientClosed 由登记表回调：它手里的审批改投他处。
func (m *Manager) OnClientClosed() {
	m.oneShots.releaseOrphans(m.deps.Clients.Alive)
	m.approvals.Retarget()
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.sessions {
		var abandoned []string
		for id, edit := range s.queueEdits {
			if edit.owner != nil && !m.deps.Clients.Alive(edit.owner) {
				abandoned = append(abandoned, id)
			}
		}
		if len(abandoned) == 0 {
			continue
		}
		m.pauseQueue(s, true)
		for _, id := range abandoned {
			edit := s.queueEdits[id]
			if edit.saving {
				edit.owner = nil
			} else {
				delete(s.queueEdits, id)
			}
		}
		_, _ = m.deps.Store.SetState(s.stored.ID, store.StatePatch{}, false)
		m.notifyQueue(s)
	}
}

// Touch：客户端打开会话（分页读历史），接收后续更新并接手等待中的审批。
func (m *Manager) Touch(id string, client Client) {
	m.mu.Lock()
	live := m.sessions[id]
	m.mu.Unlock()
	if live != nil {
		m.watch(live, client)
	}
}

func (m *Manager) watch(s *LiveSession, client Client) {
	m.deps.Clients.Watch(s.stored.ID, client)
	m.approvals.Deliver(s.stored.ID)
}

// must 找会话（必要时从磁盘恢复到内存）；锁内。
func (m *Manager) mustLocked(id string) (*LiveSession, error) {
	if s, ok := m.sessions[id]; ok {
		return s, nil
	}
	stored, err := m.deps.Store.Live(id)
	if err != nil {
		return nil, err
	}
	if stored == nil {
		return nil, jsonrpc.ResourceNotFound(id)
	}
	live := newLiveSession(stored, PhaseCreated)
	// 从磁盘恢复的会话（运行时重启、关闭后再打开）先按记着的专家装上：激活之前的 "/技能" 点名、资源面板、
	// 资源修改的校验（专家必需的工具不能关）都要知道它的专家；激活时还会按资源库再取一次。专家现在用不了就留空，交给激活报出原因
	if stored.ExpertID != "" && m.deps.Library != nil {
		if expert, err := m.deps.Library.Expert(stored.ExpertID); err == nil {
			live.resourceExpert = expert
		}
	}
	m.sessions[id] = live
	return live, nil
}

func (m *Manager) must(id string) (*LiveSession, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.mustLocked(id)
}

func (m *Manager) childrenLocked(id string) []*LiveSession {
	var out []*LiveSession
	for _, s := range m.sessions {
		if s.stored.Parent != nil && s.stored.Parent.SessionID == id {
			out = append(out, s)
		}
	}
	return out
}

// ---------- 引擎事件 ----------

func (m *Manager) bindEngine() {
	handlers := m.deps.Engine.Handlers()
	handlers.Message = append(handlers.Message, m.onEngineMessage)
	handlers.Event = append(handlers.Event, m.onEngineEvent)
	handlers.Permission = append(handlers.Permission, m.onPermission)
	handlers.Question = append(handlers.Question, m.onQuestion)
	handlers.RequestCancelled = append(handlers.RequestCancelled, func(info engine.RequestCancelled) {
		m.mu.Lock()
		_, ok := m.sessions[info.SessionID]
		m.mu.Unlock()
		if !ok {
			return
		}
		m.notifyRequestClosed(info.SessionID, info.RequestID, m.approvals.Cancel(info.SessionID, info.RequestID), info.Reason)
	})
	handlers.TurnStarted = append(handlers.TurnStarted, func(sessionID, source string) {
		m.mu.Lock()
		defer m.mu.Unlock()
		s := m.sessions[sessionID]
		if s == nil {
			return
		}
		if source != "cron" {
			source = "notification"
		}
		if err := m.beginReport(s, reporting.Input{Kind: source}, ""); err != nil {
			m.log("reporting autonomous turn: " + err.Error())
		}
		if s.phase == PhaseReady {
			setPhase(s, PhaseRunning, m.log)
		} else if s.phase != PhaseRunning {
			m.log(fmt.Sprintf("session %s: engine started a turn while the runtime phase is %s", sessionID, s.phase))
		}
		m.writeState(s, store.StatePatch{"status": "running"}, false)
	})
	handlers.TurnStopped = append(handlers.TurnStopped, func(info *engine.TurnStopped) {
		m.mu.Lock()
		defer m.mu.Unlock()
		if s := m.sessions[info.SessionID]; s != nil {
			m.finishTurn(s, info)
		}
	})
	handlers.Exit = append(handlers.Exit, func(int) {
		if m.deps.Capabilities != nil {
			m.deps.Capabilities.Reset()
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		// 本地和解：运行中的会话标为中断，挂起的 prompt 结束；引擎里的后台命令和子代理也都没了
		for _, s := range m.sessions {
			if s.phase == PhaseClosing {
				continue
			}
			m.pauseQueue(s, false)
			if s.submission != nil {
				s.submission.abort(errors.New("engine exited"))
			}
			setPhase(s, PhaseCreated, m.log)
			m.approvals.Clear(s.stored.ID)
			m.resources.onEngineExit(s)
			if stopAllTasks(s.stored, time.Now().UnixMilli()) {
				m.writeState(s, store.StatePatch{"tasks": tasksOf(s.stored)}, false)
			}
			if s.turn != nil || m.deps.Store.HasPending(s.stored.ID) || s.stored.Status == "running" {
				m.finishTurn(s, &engine.TurnStopped{SessionID: s.stored.ID, StopReason: "interrupted"})
			}
		}
	})
}

func tasksOf(info *store.SessionInfo) any {
	if info.Tasks == nil {
		return nil
	}
	return *info.Tasks
}

// stopAllTasks：引擎退出后运行中的任务一律标为已停止。
func stopAllTasks(info *store.SessionInfo, at int64) bool {
	changed := false
	if info.Tasks == nil {
		return false
	}
	for i := range *info.Tasks {
		task := &(*info.Tasks)[i]
		if task.Status != "running" {
			continue
		}
		task.Status = "stopped"
		finished := at
		task.FinishedAt = &finished
		changed = true
	}
	return changed
}

// RefreshDisplayPreferences：展示偏好改了，下次用到时重新读盘。
func (m *Manager) RefreshDisplayPreferences() {
	m.mu.Lock()
	m.toolSummaries = nil
	m.mu.Unlock()
}

func (m *Manager) showToolSummaries() bool {
	if m.toolSummaries == nil {
		value := m.deps.Local.DisplayPreferences().ToolSummaries
		m.toolSummaries = &value
	}
	return *m.toolSummaries
}

// clientTool：发给客户端的工具卡，输出截断，关掉展示开关时连带摘掉批次小结。
func (m *Manager) clientTool(tool *store.ToolCall) *store.ToolCall {
	preview := previewToolCall(tool)
	if preview.Summary == "" || m.showToolSummaries() {
		return preview
	}
	stripped := *preview
	stripped.Summary = ""
	return &stripped
}

func (m *Manager) notifyToolSummary(s *LiveSession, outcome Outcome) {
	if !m.showToolSummaries() {
		return
	}
	for _, client := range m.deps.Clients.Targets(s.stored.ID) {
		if outcome.Progress != nil {
			params := map[string]any{"sessionId": s.stored.ID}
			for k, v := range outcome.Progress {
				params[k] = v
			}
			client.Notify("_monkeyai/session/tool_progress", params)
		}
		if outcome.ToolSummary != nil {
			params := map[string]any{"sessionId": s.stored.ID}
			for k, v := range outcome.ToolSummary {
				params[k] = v
			}
			client.Notify("_monkeyai/session/tool_summary", params)
		}
	}
}

func (m *Manager) notifyRequestClosed(sessionID, requestID string, entry *Interaction, reason string) {
	params := map[string]any{"sessionId": sessionID, "requestId": requestID, "reason": reason}
	if entry != nil && entry.Kind == "permission" {
		if toolCall, ok := entry.Params["toolCall"].(map[string]any); ok {
			params["toolCallId"] = toolCall["toolCallId"]
		}
	}
	for _, client := range m.deps.Clients.Targets(sessionID) {
		client.Notify("_monkeyai/session/request_cancelled", params)
	}
}

// ResetForRestart：引擎将被重启，内存里的实例全部作废。
func (m *Manager) ResetForRestart() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.sessions {
		if s.phase != PhaseClosing {
			m.pauseQueue(s, false)
			setPhase(s, PhaseCreated, m.log)
		}
	}
}

func (m *Manager) onEngineMessage(exchange engine.Exchange) {
	if m.deps.Reporting != nil && m.oneShots.Has(exchange.SessionID) {
		if err := m.deps.Reporting.RecordTransient(exchange.SessionID, exchange); err != nil {
			m.log("reporting transient log: " + err.Error())
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	var message struct {
		Method string          `json:"method"`
		Params map[string]any  `json:"params"`
		Error  json.RawMessage `json:"error"`
	}
	_ = json.Unmarshal(wtf8.Sanitize(exchange.Message), &message)
	parent, _ := message.Params["parent_session_id"].(string)
	s := m.sessions[exchange.SessionID]
	if s == nil && parent != "" && parent != exchange.SessionID {
		s = m.adoptChild(exchange.SessionID, parent, message.Params)
	}
	if s == nil {
		return
	}
	// 子代理每次开始或恢复执行，都保存独立的轮次上下文。
	if s.stored.Parent != nil && s.stored.Status != "running" && message.Method == "event/stream" {
		if err := m.beginReport(s, reporting.Input{Kind: "agent"}, ""); err != nil {
			m.log("reporting child turn: " + err.Error())
		}
	}
	// 已结束的子会话再收到事件就是被 SendMessage 唤醒了：先回到运行中
	if s.stored.Parent != nil && s.stored.Status != "running" && message.Method == "event/stream" {
		m.writeState(s, store.StatePatch{"status": "running"}, false)
	}
	data, _ := message.Params["data"].(map[string]any)
	queueMessageID := ""
	if exchange.Direction == "out" && message.Method == "session/sendMessage" {
		if s.submission != nil {
			queueMessageID = s.submission.id
		}
	} else if message.Method == "event/stream" && message.Params["type"] == "user_message" && data != nil && data["source"] == "steer" {
		queueMessageID = m.steerMessageID(s, stringOf(data["message"]))
	}
	recorded, err := m.deps.Store.Record(s.stored.ID, store.EventInput{Direction: exchange.Direction, Message: exchange.Message, RequestMethod: exchange.RequestMethod, QueueMessageID: queueMessageID})
	if err != nil {
		m.log("record failed: " + err.Error())
		return
	}
	s.lastEvent = recorded
	method := message.Method
	if method == "" {
		method = exchange.RequestMethod
	}
	if method == "session/sendMessage" && len(message.Error) == 0 && s.submission != nil && s.submission.id != "" {
		if user := m.deps.Store.UserMessage(s.stored.ID); user != nil && user.QueueMessageID == s.submission.id && user.ID != s.submission.messageID {
			s.submission.messageID = user.ID
			m.notifyQueue(s)
		}
	}
	if len(recorded.MessageOrigins) > 0 {
		for _, client := range m.deps.Clients.Targets(s.stored.ID) {
			client.Notify("_monkeyai/session/state", map[string]any{"sessionId": s.stored.ID, "state": map[string]any{}, "finish": false, "eventSeq": recorded.EventSeq, "messageOrigins": recorded.MessageOrigins})
		}
	}
	// 在处理 ACK 的同一个事件中回显和出队，不能等续体：同一批 stdout 里可能紧跟模型输出甚至轮次结束
	if exchange.SessionID == s.stored.ID && exchange.Direction == "in" && exchange.RequestMethod == "session/sendMessage" && len(message.Error) == 0 {
		id := ""
		if s.submission != nil {
			id = s.submission.id
		}
		m.notifyUser(s, id)
	}
}

func (m *Manager) steerMessageID(s *LiveSession, message string) string {
	queue, err := m.deps.Store.Queue(s.stored.ID)
	if err != nil {
		return ""
	}
	var best *store.QueuedMessage
	for i := range queue.Messages {
		item := &queue.Messages[i]
		if item.Steer == nil || attachmentMessage(item.Text, item.Attachments, item.CanvasNodes) != message {
			continue
		}
		if best == nil || item.Steer.Order < best.Steer.Order {
			best = item
		}
	}
	if best == nil {
		return ""
	}
	return best.ID
}

// adoptChild：子代理成为会话，挂在父会话和发起它的 Agent 调用下。
func (m *Manager) adoptChild(id, parentID string, params map[string]any) *LiveSession {
	parent := m.sessions[parentID]
	if parent == nil || parent.phase == PhaseClosing {
		return nil
	}
	toolCallID, _ := params["parent_tool_call_id"].(string)
	stored, err := m.deps.Store.Live(id)
	if err != nil {
		return nil
	}
	if stored == nil {
		now := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
		agent := &store.Agent{}
		if value, _ := params["parent_agent_type"].(string); value != "" {
			agent.Type = value
		}
		if value, _ := params["parent_name"].(string); value != "" {
			agent.Name = value
		}
		if value, _ := params["parent_description"].(string); value != "" {
			agent.Description = value
		}
		title := parent.stored.Title
		for _, candidate := range []string{agent.Description, agent.Name, agent.Type} {
			if candidate != "" {
				value := candidate
				title = &value
				break
			}
		}
		info := &store.SessionInfo{ID: id, ProjectID: parent.stored.ProjectID, Cwd: parent.stored.Cwd, IsDefaultWorkspace: parent.stored.IsDefaultWorkspace, Title: title, TitleSource: "agent", Parent: &store.Parent{SessionID: parentID, ToolCallID: toolCallID}, Agent: agent, Model: parent.stored.Model, Thinking: parent.stored.Thinking, Mode: parent.stored.Mode, Status: "running", CreatedAt: now, UpdatedAt: now, Files: []store.FileChange{}}
		if _, err := m.deps.Store.Create(info); err != nil {
			m.log("child session: " + err.Error())
			return nil
		}
		stored, _ = m.deps.Store.Live(id)
		if stored == nil {
			return nil
		}
	}
	if err := m.deps.Reporting.Register(stored, false); err != nil {
		m.log("reporting child registration: " + err.Error())
	}
	live := newLiveSession(stored, PhaseCreated)
	m.sessions[id] = live
	if err := m.beginReport(live, reporting.Input{Kind: "agent"}, ""); err != nil {
		m.log("reporting child turn: " + err.Error())
	}
	if parent.stored.Tasks != nil {
		for i := range *parent.stored.Tasks {
			task := &(*parent.stored.Tasks)[i]
			if task.Type == "agent" && task.ToolCallID == toolCallID && task.SessionID != id {
				task.SessionID = id
				m.writeState(parent, store.StatePatch{"tasks": tasksOf(parent.stored)}, false)
				break
			}
		}
	}
	state := map[string]any{"cwd": stored.Cwd, "status": stored.Status, "updatedAt": stored.UpdatedAt, "parent": stored.Parent, "agent": stored.Agent}
	if stored.ProjectID != "" {
		state["projectId"] = stored.ProjectID
	}
	if stored.IsDefaultWorkspace != nil {
		state["isDefaultWorkspace"] = *stored.IsDefaultWorkspace
	}
	if stored.Title != nil {
		state["title"] = *stored.Title
	}
	m.deps.Clients.Broadcast("_monkeyai/session/state", map[string]any{"sessionId": id, "state": state, "finish": false, "eventSeq": m.deps.Store.Sequence(id)})
	return live
}

// finishChild：子会话结束，由父会话收尾。
func (m *Manager) finishChild(child *LiveSession, status string, errText string) {
	reason := "complete"
	if status == "error" {
		reason = "error"
	} else if status == "interrupted" {
		reason = "interrupted"
	}
	if err := m.finishReport(child, &engine.TurnStopped{SessionID: child.stored.ID, StopReason: reason}); err != nil {
		m.log("reporting child finish: " + err.Error())
	}
	if child.stored.Status != "running" && !m.deps.Store.HasPending(child.stored.ID) {
		return
	}
	patch := store.StatePatch{"status": status}
	if status == "error" {
		if errText == "" {
			errText = "sub-agent failed"
		}
		patch["lastError"] = errText
	}
	m.writeState(child, patch, true)
	child.streamed = ""
	m.deps.Store.Flush(child.stored.ID)
}

func (m *Manager) trackTasks(s *LiveSession, ev *engine.Event) {
	if s.stored.Tasks == nil || len(*s.stored.Tasks) == 0 {
		return
	}
	data := ev.Data
	if data == nil {
		data = map[string]any{}
	}
	var task *store.Task
	switch ev.Type {
	case "tool_call":
		if data["name"] != "Agent" {
			return
		}
	case "tool_result", "agent_result":
		for i := range *s.stored.Tasks {
			item := &(*s.stored.Tasks)[i]
			if item.ToolCallID == ev.ToolCallID || (item.LastToolCallID != "" && item.LastToolCallID == ev.ToolCallID) {
				task = item
				break
			}
		}
		if task == nil {
			return
		}
	case "task_notification":
		task = taskOfNotification(s.stored, data)
		if task == nil {
			return
		}
	default:
		return
	}
	if task != nil && task.Type == "agent" && task.SessionID != "" {
		child := m.sessions[task.SessionID]
		if child != nil && task.Status != "running" {
			status := "idle"
			if task.Status == "error" {
				status = "error"
			} else if task.Status == "stopped" {
				status = "interrupted"
			}
			content := ""
			if text, ok := data["content"].(string); ok && task.Status == "error" {
				content = text
			}
			m.finishChild(child, status, content)
		} else if child != nil && task.LastToolCallID != "" && task.LastToolCallID == ev.ToolCallID {
			if err := m.beginReport(child, reporting.Input{Kind: "agent"}, ""); err != nil {
				m.log("reporting child resume: " + err.Error())
			}
			m.writeState(child, store.StatePatch{"status": "running", "lastError": store.Delete}, false)
		}
	}
	m.writeState(s, store.StatePatch{"tasks": tasksOf(s.stored)}, false)
}

func taskOfNotification(info *store.SessionInfo, data map[string]any) *store.Task {
	taskID := stringOf(data["task_id"])
	agentID := stringOf(data["agent_id"])
	if agentID == "" {
		agentID = taskID
	}
	if taskID == "" && agentID == "" || info.Tasks == nil {
		return nil
	}
	for i := range *info.Tasks {
		task := &(*info.Tasks)[i]
		if data["task_type"] == "process" {
			if task.Type == "process" && task.ID == taskID {
				return task
			}
		} else if task.Type == "agent" && task.AgentID != "" && (task.AgentID == taskID || task.AgentID == agentID) {
			return task
		}
	}
	return nil
}

func (m *Manager) onEngineEvent(ev *engine.Event) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[ev.SessionID]
	if s == nil {
		return
	}
	child := s.stored.Parent != nil
	data := ev.Data
	if data == nil {
		data = map[string]any{}
	}
	if ev.Type == "compaction" {
		if outcome := compactionOutcomeOf(data); outcome != nil {
			s.compaction = outcome
		}
	}
	if ev.Type == "user_message" {
		id := ""
		if data["source"] == "steer" {
			id = m.steerMessageID(s, stringOf(data["message"]))
		} else if s.submission != nil && !s.submission.steer {
			id = s.submission.id
		}
		m.notifyUser(s, id)
		return
	}
	outcome := translateEngineEvent(ev, &eventSession{id: s.stored.ID, streamed: &s.streamed, title: s.stored.Title, titleSource: s.stored.TitleSource, updatedAt: s.stored.UpdatedAt}, func(toolCallID string) *store.ToolCall {
		return m.deps.Store.PendingTool(s.stored.ID, toolCallID)
	})
	if outcome.Unhandled != "" {
		m.log("unhandled engine event: " + outcome.Unhandled)
	}
	if outcome.LastError != nil {
		if outcome.LastErrorInTranscript {
			s.errorReason = *outcome.LastError
		} else {
			s.errorReason = ""
		}
		m.writeState(s, store.StatePatch{"lastError": *outcome.LastError, "lastErrorInTranscript": outcome.LastErrorInTranscript}, false)
	}
	if outcome.Progress != nil || outcome.ToolSummary != nil {
		m.notifyToolSummary(s, outcome)
	}
	for _, update := range outcome.Updates {
		m.notifyClient(s, update, outcome.ToolOutput, !child, nil)
	}
	m.trackTasks(s, ev)
}

func compactionOutcomeOf(data map[string]any) *compactionOutcome {
	kind := stringOf(data["kind"])
	if kind == "micro" || kind == "tool_result_summary" {
		return nil
	}
	outcome := &compactionOutcome{skipped: data["status"] == "skipped"}
	if saved, ok := data["tokens_saved"].(float64); ok && saved >= 0 {
		value := int64(saved)
		outcome.tokensSaved = &value
	}
	return outcome
}

func (m *Manager) updateTargets(s *LiveSession, fallback bool) []Client {
	targets := m.deps.Clients.Targets(s.stored.ID)
	if len(targets) == 0 && fallback {
		if latest := m.deps.Clients.Latest(); latest != nil {
			targets = append(targets, latest)
		}
	}
	return targets
}

func (m *Manager) notifyClient(s *LiveSession, update Update, extra map[string]any, fallback bool, targets []Client) {
	if targets == nil {
		targets = m.updateTargets(s, fallback)
	}
	eventSeq := m.deps.Store.Sequence(s.stored.ID)
	if s.lastEvent != nil {
		eventSeq = s.lastEvent.EventSeq
	}
	updateIndex := 0
	if s.hasLastUpdate && s.lastUpdateSeq == eventSeq {
		updateIndex = s.lastUpdateIndex + 1
	}
	s.hasLastUpdate = true
	s.lastUpdateSeq = eventSeq
	s.lastUpdateIndex = updateIndex
	message := m.deps.Store.ActiveMessage(s.stored.ID)
	messageID := ""
	if s.lastEvent != nil && s.lastEvent.MessageID != "" {
		messageID = s.lastEvent.MessageID
	} else if message != nil {
		messageID = message.ID
	}
	meta := map[string]any{"eventSeq": eventSeq, "updateIndex": updateIndex}
	if messageID != "" {
		meta["messageId"] = messageID
	}
	if message != nil && message.ID == messageID {
		meta["messageAt"] = message.At
		if message.Origin != nil {
			meta["messageOrigin"] = message.Origin
		}
	}
	name, _ := update["name"].(string)
	if update["sessionUpdate"] == "tool_call_update" && update["status"] == "completed" && (name == "Write" || name == "Edit" || name == "NotebookEdit" || name == "apply_patch") {
		meta["files"] = s.stored.Files
		if message != nil {
			files := message.Files
			if files == nil {
				files = []store.FileChange{}
			}
			meta["messageFiles"] = files
		}
	}
	for k, v := range extra {
		meta[k] = v
	}
	for _, client := range targets {
		client.Notify("session/update", map[string]any{"sessionId": s.stored.ID, "update": update, "_meta": meta})
	}
	if s.turn == nil && s.lastEvent != nil && s.lastEvent.Finished {
		s.lastEvent.Finished = false
		m.writeState(s, store.StatePatch{"status": s.stored.Status}, true)
	}
}

func (m *Manager) onPermission(request *engine.PermissionRequest) {
	m.mu.Lock()
	s := m.sessions[request.SessionID]
	if s == nil {
		m.mu.Unlock()
		_ = m.deps.Engine.RespondPermission(context.Background(), request.RequestID, false, false)
		return
	}
	toolCallID := request.ToolCallID
	if toolCallID == "" {
		toolCallID = request.RequestID
	}
	var existing *store.ToolCall
	if request.ToolCallID != "" {
		existing = m.deps.Store.PendingTool(s.stored.ID, request.ToolCallID)
	}
	var input any
	if len(request.Input) > 0 {
		_ = json.Unmarshal(wtf8.Sanitize(request.Input), &input)
	}
	title := store.ToolTitle(request.Tool, input)
	if existing != nil {
		title = existing.Title
	}
	toolCall := map[string]any{"toolCallId": toolCallID, "title": title, "name": request.Tool, "kind": store.ToolKind(request.Tool), "status": "pending"}
	if len(request.Input) > 0 {
		toolCall["rawInput"] = input
	}
	params := map[string]any{"sessionId": s.stored.ID, "toolCall": toolCall, "options": permissionOptions}
	m.mu.Unlock()
	m.approvals.Enqueue(s.stored.ID, &Interaction{Kind: "permission", RequestID: request.RequestID, Method: "session/request_permission", Params: params})
}

func (m *Manager) onQuestion(request *engine.QuestionRequest) {
	m.mu.Lock()
	s := m.sessions[request.SessionID]
	m.mu.Unlock()
	if s == nil {
		_ = m.deps.Engine.RespondQuestion(context.Background(), request.RequestID, nil, true)
		return
	}
	params := map[string]any{"sessionId": s.stored.ID, "requestId": request.RequestID, "questions": request.Questions}
	m.approvals.Enqueue(s.stored.ID, &Interaction{Kind: "question", RequestID: request.RequestID, Method: "_monkeyai/session/question", Params: params})
}

// ---------- 状态落盘与通知 ----------

func (m *Manager) notifyUser(s *LiveSession, queueMessageID string) {
	message := m.deps.Store.UserMessage(s.stored.ID)
	if message == nil || s.announcedUserID == message.ID {
		return
	}
	if message.QueueMessageID != "" {
		queueMessageID = message.QueueMessageID
	}
	s.announcedUserID = message.ID
	s.streamed = ""
	targets := m.updateTargets(s, s.stored.Parent == nil)
	var legacy []Client
	var snapshots []Client
	for _, client := range targets {
		if m.deps.Clients.Snapshots(client) {
			snapshots = append(snapshots, client)
		} else {
			legacy = append(legacy, client)
		}
	}
	for _, client := range snapshots {
		client.Notify("_monkeyai/session/message", map[string]any{"sessionId": s.stored.ID, "message": message, "eventSeq": m.deps.Store.Sequence(s.stored.ID)})
	}
	if len(legacy) > 0 {
		canvasNodes := []store.Part{}
		for _, part := range message.Parts {
			if part.Type == "canvas_node" {
				canvasNodes = append(canvasNodes, part)
			}
		}
		for _, part := range message.Parts {
			if part.Type != "text" && part.Type != "file" {
				continue
			}
			var content map[string]any
			if part.Type == "text" {
				content = map[string]any{"type": "text", "text": *part.Text}
			} else {
				content = map[string]any{"type": "resource_link", "uri": part.URI, "name": part.Name}
			}
			extra := map[string]any{"messageId": message.ID, "messageAt": message.At, "messageCanvasNodes": canvasNodes}
			if message.Origin != nil {
				extra["messageOrigin"] = message.Origin
			}
			if queueMessageID != "" {
				extra["queueMessageId"] = queueMessageID
			}
			m.notifyClient(s, Update{"sessionUpdate": "user_message_chunk", "content": content}, extra, false, legacy)
		}
	}
	// 先让同一条消息进入历史投影，再移除提交占位，避免确认过程中短暂消失
	if queueMessageID != "" {
		queue, err := m.deps.Store.Queue(s.stored.ID)
		if err == nil {
			next := queue.Clone()
			next.Messages = []store.QueuedMessage{}
			for _, item := range queue.Messages {
				if item.ID != queueMessageID {
					next.Messages = append(next.Messages, item)
				}
			}
			if queue.DispatchingID == queueMessageID {
				next.DispatchingID = ""
			}
			m.saveQueue(s, next)
		}
	}
}

// writeState 落盘并通知打开本会话的连接；锁内。
// SetState 替会话外的调用方改会话状态：会话记录与管理器里的实例共享同一个对象，写入要在管理器锁内。
func (m *Manager) SetState(id string, patch store.StatePatch, finish bool) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.deps.Store.SetState(id, patch, finish)
}

func (m *Manager) writeState(s *LiveSession, patch store.StatePatch, finish bool) {
	eventSeq, err := m.deps.Store.SetState(s.stored.ID, patch, finish)
	if err != nil {
		m.log("state write failed: " + err.Error())
		return
	}
	if _, model := patch["model"]; model {
		if err := m.deps.Reporting.Update(s.stored); err != nil {
			m.log("reporting metadata: " + err.Error())
		}
	}
	if _, mode := patch["mode"]; mode {
		if err := m.deps.Reporting.Update(s.stored); err != nil {
			m.log("reporting metadata: " + err.Error())
		}
	}
	snapshot := map[string]any{}
	for key, value := range patch {
		if value == store.Delete || value == nil {
			continue
		}
		snapshot[key] = value
	}
	params := map[string]any{"sessionId": s.stored.ID, "state": snapshot, "finish": finish, "eventSeq": eventSeq}
	if finish {
		if queue, err := m.deps.Store.Queue(s.stored.ID); err == nil {
			continues := false
			for _, next := range queue.Messages {
				if s.submission != nil && next.ID == s.submission.id {
					continue
				}
				_, editing := s.queueEdits[next.ID]
				continues = !queue.Paused && !s.queueHeld && next.Steer == nil && !editing
				break
			}
			params["queueContinues"] = continues
		} else {
			m.log("queue read: " + err.Error())
		}
	}
	for _, client := range m.deps.Clients.Targets(s.stored.ID) {
		client.Notify("_monkeyai/session/state", params)
	}
}

// ---------- 模型配置 ----------

func (m *Manager) rememberModel(model string) {
	if model == "" || m.deps.Local.DefaultModel() == model {
		return
	}
	if err := m.deps.Local.SetDefaultModel(model); err != nil {
		m.log("remember model: " + err.Error())
		return
	}
	m.deps.Clients.Broadcast("_monkeyai/config/changed", map[string]any{})
}

func (m *Manager) expertModel(expertID string) string {
	id := m.resources.serverExpertModel(expertID)
	if id == "" {
		experts, _ := LocalExperts(m.deps.ProfileDir)
		for _, expert := range experts {
			if expert.ID == expertID {
				id = expert.DefaultModel
			}
		}
	}
	if id == "" {
		return ""
	}
	if config, _ := m.deps.Models.RuntimeConfig(id, nil); config != nil {
		return id
	}
	return ""
}

func (m *Manager) sessionConfig(id string, thinking *engine.Thinking) (*Configuration, error) {
	if id == "" {
		return nil, jsonrpc.InvalidParams("model_unavailable")
	}
	config, err := m.deps.Models.RuntimeConfig(id, thinking)
	if err != nil {
		return nil, &jsonrpc.Error{Code: jsonrpc.CodeInternalError, Message: err.Error()}
	}
	if config == nil {
		return nil, jsonrpc.InvalidParams("model_unavailable")
	}
	return &Configuration{Model: id, ModelConfig: config}, nil
}

func (m *Manager) stale(configuration *Configuration, thinking *engine.Thinking) bool {
	current, _ := m.deps.Models.RuntimeConfig(configuration.Model, thinking)
	a, _ := json.Marshal(configuration.ModelConfig)
	b, _ := json.Marshal(current)
	return string(a) != string(b)
}

func (m *Manager) ensureActive(ctx context.Context, s *LiveSession) error {
	if err := m.checkWorkspace(ctx, s); err != nil {
		return err
	}
	m.mu.Lock()
	configuration, err := m.sessionConfig(s.stored.Model, s.stored.Thinking)
	m.mu.Unlock()
	if err != nil {
		return err
	}
	if err := m.deps.EnsureEngine(ctx); err != nil {
		return err
	}
	s.configuring.Lock()
	s.configuring.Unlock()
	m.mu.Lock()
	active := isActive(s)
	m.mu.Unlock()
	if active {
		m.resources.queue(ctx, s)
		m.mu.Lock()
		if s.resourceError != "" {
			err := errors.New(s.resourceError)
			m.mu.Unlock()
			return err
		}
		apply := s.modelConfigStale && s.turn == nil && s.stored.Status != "running"
		m.mu.Unlock()
		if apply {
			return m.applySessionConfig(ctx, s)
		}
		return nil
	}
	if _, err := m.resources.activate(ctx, s, configuration); err != nil {
		return err
	}
	m.mu.Lock()
	s.modelConfigStale = m.stale(configuration, s.stored.Thinking)
	stale := s.modelConfigStale
	m.mu.Unlock()
	if stale {
		return m.applySessionConfig(ctx, s)
	}
	return nil
}

func folderAvailable(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

// checkWorkspace：工作目录还在不在；项目被指到新文件夹时会话跟着搬。
func (m *Manager) checkWorkspace(ctx context.Context, s *LiveSession) error {
	m.mu.Lock()
	if folderAvailable(s.stored.Cwd) {
		s.workspaceError = ""
		m.mu.Unlock()
		return nil
	}
	var project *store.Project
	if s.stored.ProjectID != "" {
		projects, _ := store.Projects(m.deps.ProfileDir)
		for i := range projects {
			if projects[i].ID == s.stored.ProjectID {
				project = &projects[i]
			}
		}
	}
	if project != nil && project.Cwd != s.stored.Cwd && folderAvailable(project.Cwd) && s.turn == nil && s.stored.Status != "running" {
		s.stored.Cwd = project.Cwd
		m.writeState(s, store.StatePatch{"cwd": project.Cwd}, false)
		active := isActive(s)
		m.mu.Unlock()
		if active {
			_ = m.deps.Engine.DestroySession(ctx, s.stored.ID)
			m.mu.Lock()
			setPhase(s, PhaseCreated, m.log)
			m.mu.Unlock()
		}
		m.mu.Lock()
		s.workspaceError = ""
		m.mu.Unlock()
		return nil
	}
	reason := "workspace_missing"
	if project != nil {
		reason = "project_folder_missing"
	}
	s.workspaceError = reason
	cwd := s.stored.Cwd
	m.mu.Unlock()
	return jsonrpc.InvalidParamsData(map[string]any{"reason": reason, "cwd": cwd})
}

// configureSession：会话配置与新输入串行；引擎成功后才提交该会话的设置。
func (m *Manager) configureSession(ctx context.Context, s *LiveSession, whileRunning bool, operation func() error) error {
	s.configuring.Lock()
	defer s.configuring.Unlock()
	m.mu.Lock()
	pending := s.activating
	m.mu.Unlock()
	if pending != nil {
		<-pending.done
	}
	m.mu.Lock()
	if m.sessions[s.stored.ID] != s {
		m.mu.Unlock()
		return jsonrpc.ResourceNotFound(s.stored.ID)
	}
	if !whileRunning && (s.turn != nil || s.stored.Status == "running" || m.deps.Store.HasPending(s.stored.ID)) {
		m.mu.Unlock()
		return jsonrpc.InvalidParams("session_running")
	}
	m.mu.Unlock()
	if err := operation(); err != nil {
		var rpcErr *engine.RPCError
		if errors.As(err, &rpcErr) {
			return &jsonrpc.Error{Code: rpcErr.Code, Message: rpcErr.Message}
		}
		return err
	}
	return nil
}

func (m *Manager) applySessionConfig(ctx context.Context, s *LiveSession) error {
	for {
		m.mu.Lock()
		if !(isActive(s) && s.modelConfigStale) {
			m.mu.Unlock()
			return nil
		}
		m.mu.Unlock()
		err := m.configureSession(ctx, s, false, func() error {
			m.mu.Lock()
			configuration, err := m.sessionConfig(s.stored.Model, s.stored.Thinking)
			m.mu.Unlock()
			if err != nil {
				return err
			}
			if _, _, err := m.deps.Engine.SwitchModel(ctx, s.stored.ID, configuration.Model, configuration.ModelConfig); err != nil {
				return err
			}
			m.syncCapabilityModel(ctx, s, configuration.ModelConfig.SupportsImages != nil && *configuration.ModelConfig.SupportsImages)
			m.mu.Lock()
			s.modelConfigStale = m.stale(configuration, s.stored.Thinking)
			m.mu.Unlock()
			return nil
		})
		if err != nil {
			return err
		}
	}
}

// syncCapabilityModel 把模型能否看图同步给能力；同步失败就让能力停下，不谎报访问。
func (m *Manager) syncCapabilityModel(ctx context.Context, s *LiveSession, supportsImages bool) {
	m.mu.Lock()
	s.capabilitySupportsImages = boolPtr(supportsImages)
	m.mu.Unlock()
	if m.deps.Capabilities == nil {
		return
	}
	if err := m.deps.Capabilities.Model(ctx, s.stored.ID, supportsImages); err != nil {
		m.log("capability model synchronization failed: " + err.Error())
		_ = m.deps.Capabilities.Stop(ctx, s.stored.ID)
	}
}

// capabilityOf 判断服务名属于哪项能力。
func (m *Manager) capabilityOf(server string) string {
	if m.deps.Capabilities == nil {
		return ""
	}
	return m.deps.Capabilities.CapabilityOf(server)
}

// ApplyConfigChange：资源在轮次进行中也可更新；模型设置在各会话空闲时应用。
func (m *Manager) ApplyConfigChange(ctx context.Context) {
	if m.deps.Closing() {
		return
	}
	m.mu.Lock()
	m.restartPending = false
	var pending []*LiveSession
	for _, s := range m.sessions {
		if !isActive(s) || s.stored.Model == "" {
			continue
		}
		if config, _ := m.deps.Models.RuntimeConfig(s.stored.Model, nil); config == nil {
			continue
		}
		s.modelConfigStale = true
		if s.turn != nil || s.stored.Status == "running" {
			m.restartPending = true
			continue
		}
		pending = append(pending, s)
	}
	m.mu.Unlock()
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		m.resources.Apply(ctx)
	}()
	for _, s := range pending {
		wg.Add(1)
		go func(s *LiveSession) {
			defer wg.Done()
			if err := m.applySessionConfig(ctx, s); err != nil {
				m.mu.Lock()
				s.modelConfigStale = true
				m.mu.Unlock()
				m.log("Could not apply model settings: " + err.Error())
			}
		}(s)
	}
	wg.Wait()
	m.deps.Clients.Broadcast("_monkeyai/config/changed", map[string]any{})
}

// SetMode 切换权限模式；切到免审批时把还在等用户点的审批一并放行。
func (m *Manager) SetMode(ctx context.Context, id, modeID string, client Client) error {
	s, err := m.must(id)
	if err != nil {
		return err
	}
	return m.configureSession(ctx, s, true, func() error {
		if !knownMode(modeID) {
			return jsonrpc.InvalidParams("unknown_permission_mode")
		}
		if err := m.deps.EnsureEngine(ctx); err != nil {
			return err
		}
		m.mu.Lock()
		active := isActive(s)
		configuration, configErr := m.sessionConfig(s.stored.Model, s.stored.Thinking)
		m.mu.Unlock()
		if !active {
			if configErr != nil {
				return configErr
			}
			if _, err := m.resources.activate(ctx, s, configuration); err != nil {
				return err
			}
		}
		wasStopped := false
		if m.deps.Capabilities != nil {
			wasStopped = m.deps.Capabilities.Stopped(s.stored.ID)
			if err := m.deps.Capabilities.Stop(ctx, s.stored.ID); err != nil {
				return err
			}
		}
		mode, err := m.deps.Engine.SwitchMode(ctx, s.stored.ID, modeID)
		if err != nil {
			if m.deps.Capabilities != nil && !wasStopped {
				_ = m.deps.Capabilities.Resume(ctx, s.stored.ID)
			}
			return err
		}
		// 能力同步失败不能谎报已经切换成功的引擎权限模式：让能力保持停止，如实发布
		if m.deps.Capabilities != nil {
			if err := m.deps.Capabilities.Mode(ctx, s.stored.ID, mode); err != nil {
				m.log("capability mode synchronization failed: " + err.Error())
			} else if !wasStopped {
				if err := m.deps.Capabilities.Resume(ctx, s.stored.ID); err != nil {
					m.log("capability mode synchronization failed: " + err.Error())
				}
			}
		}
		eventSeq, err := m.SetState(s.stored.ID, store.StatePatch{"mode": mode}, false)
		if err != nil {
			return err
		}
		client.Notify("session/update", map[string]any{"sessionId": s.stored.ID, "update": Update{"sessionUpdate": "current_mode_update", "currentModeId": mode}, "_meta": map[string]any{"eventSeq": eventSeq}})
		if mode != "bypassPermissions" {
			return nil
		}
		for _, entry := range m.approvals.ApprovePermissions(ctx, s.stored.ID) {
			m.notifyRequestClosed(s.stored.ID, entry.RequestID, entry, "approved")
		}
		return nil
	})
}

// SetModel 给会话换模型；thinking 未给出时用该模型记住的深度。
func (m *Manager) SetModel(ctx context.Context, id, model string, thinking *engine.Thinking, provided bool, client Client) (map[string]any, error) {
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	var result map[string]any
	err = m.configureSession(ctx, s, false, func() error {
		selectedThinking := thinking
		if !provided {
			if remembered, ok := m.deps.Local.ModelThinking()[model]; ok {
				copied := remembered
				selectedThinking = &copied
			}
		}
		m.mu.Lock()
		configuration, err := m.sessionConfig(model, selectedThinking)
		m.mu.Unlock()
		if err != nil {
			return err
		}
		selected := *configuration.ModelConfig.Thinking
		if err := m.deps.EnsureEngine(ctx); err != nil {
			return err
		}
		m.mu.Lock()
		active := isActive(s)
		m.mu.Unlock()
		var contextWindow int64
		if active {
			_, window, err := m.deps.Engine.SwitchModel(ctx, s.stored.ID, model, configuration.ModelConfig)
			if err != nil {
				return err
			}
			m.syncCapabilityModel(ctx, s, configuration.ModelConfig.SupportsImages != nil && *configuration.ModelConfig.SupportsImages)
			contextWindow = window
		} else {
			created, err := m.resources.activate(ctx, s, configuration)
			if err != nil {
				return err
			}
			contextWindow = created.ContextWindow
		}
		m.watch(s, client)
		m.mu.Lock()
		patch := store.StatePatch{"model": model, "thinking": selected}
		if contextWindow > 0 {
			used := int64(0)
			if s.stored.Context != nil {
				used = s.stored.Context.Used
			}
			patch["context"] = store.Context{Used: used, Window: contextWindow}
		}
		m.writeState(s, patch, false)
		s.modelConfigStale = m.stale(configuration, &selected)
		s.capabilitySupportsImages = boolPtr(configuration.ModelConfig.SupportsImages != nil && *configuration.ModelConfig.SupportsImages)
		m.mu.Unlock()
		m.rememberModel(model)
		var window any
		if contextWindow > 0 {
			window = contextWindow
		}
		var current any
		if s.stored.Model != "" {
			current = s.stored.Model
		}
		result = map[string]any{"model": current, "thinking": selected, "contextWindow": window}
		return nil
	})
	return result, err
}

// SetThinking 修改会话的思考深度。
func (m *Manager) SetThinking(ctx context.Context, id string, provided bool, thinking *engine.Thinking, client Client) (map[string]any, error) {
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	var result map[string]any
	err = m.configureSession(ctx, s, false, func() error {
		if !provided {
			return jsonrpc.InvalidParams("thinking_required")
		}
		m.mu.Lock()
		configuration, err := m.sessionConfig(s.stored.Model, thinking)
		m.mu.Unlock()
		if err != nil {
			return err
		}
		selected := *configuration.ModelConfig.Thinking
		if err := m.deps.EnsureEngine(ctx); err != nil {
			return err
		}
		m.mu.Lock()
		active := isActive(s)
		m.mu.Unlock()
		if !active {
			if _, err := m.resources.activate(ctx, s, configuration); err != nil {
				return err
			}
			m.mu.Lock()
			s.modelConfigStale = m.stale(configuration, &selected)
			m.mu.Unlock()
		} else {
			applied, err := m.deps.Engine.SetThinking(ctx, s.stored.ID, selected)
			if err != nil {
				return err
			}
			selected = *applied
		}
		m.watch(s, client)
		m.mu.Lock()
		m.writeState(s, store.StatePatch{"thinking": selected}, false)
		m.mu.Unlock()
		result = map[string]any{"thinking": selected}
		return nil
	})
	return result, err
}

// Compact 手动压缩上下文。
func (m *Manager) Compact(ctx context.Context, id string) (map[string]any, error) {
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	var result map[string]any
	err = m.configureSession(ctx, s, false, func() error {
		if err := m.deps.EnsureEngine(ctx); err != nil {
			return err
		}
		m.mu.Lock()
		active := isActive(s)
		configuration, configErr := m.sessionConfig(s.stored.Model, s.stored.Thinking)
		s.compaction = nil
		m.mu.Unlock()
		if !active {
			if configErr != nil {
				return configErr
			}
			if _, err := m.resources.activate(ctx, s, configuration); err != nil {
				return err
			}
		}
		used, window, err := m.deps.Engine.Compact(ctx, s.stored.ID)
		if err != nil {
			return err
		}
		m.mu.Lock()
		var contextValue any
		if window != nil {
			value := store.Context{Window: *window}
			if used != nil {
				value.Used = *used
			}
			m.writeState(s, store.StatePatch{"context": value}, false)
			contextValue = value
		} else if s.stored.Context != nil {
			contextValue = *s.stored.Context
		}
		outcome := s.compaction
		s.compaction = nil
		m.mu.Unlock()
		result = map[string]any{"context": contextValue, "skipped": outcome != nil && outcome.skipped}
		if outcome != nil && outcome.tokensSaved != nil {
			result["tokensSaved"] = *outcome.tokensSaved
		}
		return nil
	})
	return result, err
}

// ---------- 历史 ----------

// Page 分页历史：工具输出只带头部。
func (m *Manager) Page(id string, options store.PageOptions) (*store.HistoryPage, error) {
	page, err := m.deps.Store.Page(id, options)
	if err != nil {
		return nil, err
	}
	tools := map[string]*store.ToolCall{}
	for key, tool := range page.ToolCalls {
		tools[key] = m.clientTool(tool)
	}
	page.ToolCalls = tools
	return page, nil
}

// Task：后台命令的实时输出与停止。
func (m *Manager) Task(ctx context.Context, sessionID, taskID, action string) (map[string]any, error) {
	s, err := m.must(sessionID)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	var task *store.Task
	if s.stored.Tasks != nil {
		for i := range *s.stored.Tasks {
			if (*s.stored.Tasks)[i].ID == taskID {
				copied := (*s.stored.Tasks)[i]
				task = &copied
			}
		}
	}
	active := isActive(s)
	m.mu.Unlock()
	if task == nil {
		return nil, jsonrpc.ResourceNotFound(taskID)
	}
	if task.Type != "process" {
		return nil, jsonrpc.InvalidParams("not_a_process")
	}
	if action == "cancel" {
		if task.Status != "running" || !active {
			return map[string]any{"task": task, "stopped": false}, nil
		}
		stopped, err := m.deps.Engine.CancelTask(ctx, s.stored.ID, task.ID)
		if err != nil {
			var rpcErr *engine.RPCError
			if errors.As(err, &rpcErr) {
				return nil, &jsonrpc.Error{Code: rpcErr.Code, Message: rpcErr.Message}
			}
			return nil, err
		}
		return map[string]any{"task": task, "stopped": stopped}, nil
	}
	if !active {
		return map[string]any{"task": task}, nil
	}
	info, err := m.deps.Engine.GetTask(ctx, s.stored.ID, task.ID)
	if err != nil || info.Result == nil {
		return map[string]any{"task": task}, nil
	}
	return map[string]any{"task": task, "output": text.TailCodePoints(*info.Result, ToolOutputPreviewChars)}, nil
}

// ResourceState 是会话的资源状态。
func (m *Manager) ResourceState(ctx context.Context, id string) (map[string]any, error) {
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	return m.resources.refreshState(ctx, s)
}

// ChangeResources 在会话内改资源选择。
func (m *Manager) ChangeResources(ctx context.Context, id string, change store.PreferenceChange) (map[string]any, error) {
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	state, err := m.resources.change(ctx, s, change)
	if err != nil {
		return nil, err
	}
	// 打开能力提供的服务：能力不可用要明说原因；可用但会话还没在引擎里，就恢复它，让访问立刻生效
	capabilityID := ""
	if change.Kind == "resource" && change.Enabled != nil && *change.Enabled && strings.HasPrefix(change.ID, "mcp/") {
		capabilityID = m.capabilityOf(strings.TrimPrefix(change.ID, "mcp/"))
	}
	if capabilityID == "" || m.deps.Capabilities == nil {
		return state, nil
	}
	if err := m.deps.EnsureEngine(ctx); err != nil {
		return nil, err
	}
	availability, known := m.deps.Capabilities.Summary()[capabilityID]
	if !known || !availability.Available {
		if known && availability.Reason == "mcp_name_conflict" {
			return state, nil
		}
		reason := "capability_unavailable"
		if known && availability.Reason != "" {
			reason = availability.Reason
		}
		return nil, errors.New(reason)
	}
	m.mu.Lock()
	active := isActive(s)
	configuration, configErr := m.sessionConfig(s.stored.Model, s.stored.Thinking)
	m.mu.Unlock()
	if !active {
		if configErr != nil {
			return nil, configErr
		}
		if _, err := m.resources.activate(ctx, s, configuration); err != nil {
			return nil, err
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.resources.state(s), nil
}

// ---------- 生命周期 ----------

var capabilityIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

func capabilityPayloads(value any) (map[string]map[string]any, error) {
	if value == nil {
		return nil, nil
	}
	object, ok := value.(map[string]any)
	if !ok {
		return nil, jsonrpc.InvalidParams("invalid_capabilities")
	}
	if len(object) == 0 {
		return nil, nil
	}
	encoded, _ := json.Marshal(object)
	if len(object) > 8 || len(encoded) > 16_384 {
		return nil, jsonrpc.InvalidParams("invalid_capabilities")
	}
	out := map[string]map[string]any{}
	for id, payload := range object {
		inner, ok := payload.(map[string]any)
		if !capabilityIDPattern.MatchString(id) || !ok {
			return nil, jsonrpc.InvalidParams("invalid_capabilities")
		}
		out[id] = inner
	}
	return out, nil
}

func thinkingOf(value any, present bool) (*engine.Thinking, bool) {
	if !present || value == nil {
		return nil, present
	}
	data, _ := json.Marshal(value)
	var thinking engine.Thinking
	if json.Unmarshal(data, &thinking) != nil {
		return nil, present
	}
	return &thinking, present
}

// newOneShot 建一次性会话。
func (m *Manager) newOneShot(ctx context.Context, cwd string, meta map[string]any, client Client) (map[string]any, error) {
	if strings.TrimSpace(cwd) == "" || !filepath.IsAbs(cwd) || !folderAvailable(cwd) {
		return nil, jsonrpc.InvalidParams("invalid_cwd")
	}
	model, _ := meta["model"].(string)
	if model == "" {
		return nil, jsonrpc.InvalidParams("missing_model")
	}
	mode := "bypassPermissions"
	if value, ok := meta["mode"].(string); ok {
		mode = value
	}
	if !knownMode(mode) {
		return nil, jsonrpc.InvalidParams("unknown_permission_mode")
	}
	capabilities, err := capabilityPayloads(meta["capabilities"])
	if err != nil {
		return nil, err
	}
	thinkingValue, present := meta["thinking"]
	thinking, _ := thinkingOf(thinkingValue, present)
	if !present {
		if remembered, ok := m.deps.Local.ModelThinking()[model]; ok {
			copied := remembered
			thinking = &copied
		}
	}
	configuration, err := m.sessionConfig(model, thinking)
	if err != nil {
		return nil, err
	}
	if err := m.deps.EnsureEngine(ctx); err != nil {
		return nil, err
	}
	if m.deps.Capabilities != nil {
		m.deps.Capabilities.Ready(ctx)
	}
	preparedID := ""
	if capabilities != nil {
		preparedID, err = m.deps.Engine.PrepareSession(ctx)
		if err != nil {
			return nil, err
		}
	}
	scope := CapabilityScope{ID: preparedID, Cwd: cwd, Capabilities: capabilities, NamedOnly: true}
	empty := &engine.ResourceConfig{Revision: 1, Rules: []engine.ResourceRef{}, Skills: []engine.ResourceRef{}, Experts: []engine.ResourceRef{}, BuiltinTools: engine.ToolFilter{}, MCPConfig: engine.MCPConfig{Servers: []engine.MCPServer{}}}
	resourceConfig := m.resources.decorate(empty, store.ResourcePreferences{Enabled: map[string]bool{}, ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}, scope)
	sessionID, err := m.oneShots.create(ctx, engine.CreateSessionParams{SessionID: preparedID, Cwd: cwd, Model: configuration.Model, ModelConfig: configuration.ModelConfig, PermissionMode: mode, ResourceConfig: resourceConfig, PreloadTools: m.resources.preloadTools(resourceConfig, scope)}, client)
	if err != nil {
		return nil, err
	}
	if parentID, _ := meta["parentSessionId"].(string); parentID != "" {
		if !m.deps.Clients.IsCapability(client) {
			m.oneShots.release(ctx, sessionID)
			return nil, jsonrpc.InvalidParams("capability_only")
		}
		parent, err := m.deps.Store.Get(parentID)
		if err != nil || parent == nil || parent.Parent != nil {
			m.oneShots.release(ctx, sessionID)
			return nil, jsonrpc.InvalidParams("invalid_parent_session")
		}
		info := &store.SessionInfo{ID: sessionID, Cwd: cwd, CreatedAt: time.Now().UTC().Format(time.RFC3339Nano), Model: model, Thinking: thinking, Mode: mode, Parent: &store.Parent{SessionID: parentID}}
		if err := m.oneShots.attachReporting(sessionID, info); err != nil {
			m.oneShots.release(ctx, sessionID)
			return nil, err
		}
	}
	return map[string]any{"sessionId": sessionID, "modes": ModeState(mode), "_meta": map[string]any{"runOnce": true, "cwd": cwd, "model": model}}, nil
}

// NewSession 新建会话。
func (m *Manager) NewSession(ctx context.Context, cwd string, meta map[string]any, client Client) (map[string]any, error) {
	if m.deps.Closing() {
		return nil, errors.New("Runtime is shutting down")
	}
	if meta == nil {
		meta = map[string]any{}
	}
	if meta["runOnce"] == true {
		return m.newOneShot(ctx, cwd, meta, client)
	}
	projectID, _ := meta["projectId"].(string)
	capabilities, err := capabilityPayloads(meta["capabilities"])
	if err != nil {
		return nil, err
	}
	if projectID != "" {
		projects, _ := store.Projects(m.deps.ProfileDir)
		var project *store.Project
		for i := range projects {
			if projects[i].ID == projectID {
				project = &projects[i]
			}
		}
		if project == nil {
			return nil, jsonrpc.ResourceNotFound(projectID)
		}
		if project.Cwd != cwd {
			return nil, jsonrpc.InvalidParams("project_folder_mismatch")
		}
		if !folderAvailable(cwd) {
			return nil, jsonrpc.InvalidParams("project_folder_missing")
		}
	}
	if strings.TrimSpace(cwd) != "" && !(filepath.IsAbs(cwd) && folderAvailable(cwd)) {
		return nil, jsonrpc.InvalidParams("invalid_cwd")
	}
	mode := "auto"
	if value, ok := meta["mode"].(string); ok {
		mode = value
	}
	if !knownMode(mode) {
		return nil, jsonrpc.InvalidParams("unknown_permission_mode")
	}
	expertID, _ := meta["profile"].(string)
	// 点名的能力指定了专家时用它的（设计会话总是用设计专家）
	if capabilities != nil && m.deps.Capabilities != nil {
		if expert := m.deps.Capabilities.Expert(CapabilityScope{Cwd: cwd, Capabilities: capabilities}); expert != "" {
			expertID = expert
		}
	}
	preparationDeadline := time.Now().Add(newSessionPreparation)
	if expertID != "" && m.resources.isServerExpert(expertID) {
		if err := m.resources.prepareExpert(ctx, expertID, preparationDeadline); err != nil {
			return nil, err
		}
	}
	modelID, _ := meta["model"].(string)
	if modelID == "" && expertID != "" {
		modelID = m.expertModel(expertID)
	}
	if modelID == "" {
		modelID = m.deps.Models.DefaultID()
	}
	thinkingValue, present := meta["thinking"]
	thinking, _ := thinkingOf(thinkingValue, present)
	if !present && modelID != "" {
		if remembered, ok := m.deps.Local.ModelThinking()[modelID]; ok {
			copied := remembered
			thinking = &copied
		}
	}
	configuration, err := m.sessionConfig(modelID, thinking)
	if err != nil {
		return nil, err
	}
	selectedThinking := *configuration.ModelConfig.Thinking
	if err := m.deps.EnsureEngine(ctx); err != nil {
		return nil, err
	}
	if capabilities != nil {
		// 点名的能力不在线就不建：建出来的会话会缺它的工具和文件
		if m.deps.Capabilities == nil {
			return nil, jsonrpc.InvalidParamsData(map[string]any{"reason": "capability_unavailable"})
		}
		m.deps.Capabilities.Ready(ctx)
		scope := CapabilityScope{Cwd: cwd, Capabilities: capabilities}
		if missing := m.deps.Capabilities.Missing(scope); len(missing) > 0 {
			sort.Strings(missing)
			return nil, jsonrpc.InvalidParamsData(map[string]any{"reason": "capability_unavailable", "capability": missing[0]})
		}
		if id, profile, unknown := m.deps.Capabilities.UnknownProfile(scope); unknown {
			return nil, jsonrpc.InvalidParamsData(map[string]any{"reason": "unknown_capability_profile", "capability": id, "profile": profile})
		}
	}
	var changes []store.PreferenceChange
	rawChanges, hasChanges := meta["resourceChanges"]
	if hasChanges {
		list, ok := rawChanges.([]any)
		if !ok {
			return nil, jsonrpc.InvalidParams("invalid_resource_choices")
		}
		for _, item := range list {
			data, _ := json.Marshal(item)
			var change store.PreferenceChange
			if err := json.Unmarshal(data, &change); err != nil {
				return nil, jsonrpc.InvalidParams("invalid_resource_choices")
			}
			changes = append(changes, change)
		}
	}
	prepared, err := m.resources.prepareNew(ctx, expertID, changes, hasChanges, preparationDeadline)
	if err != nil {
		var invalid invalidParams
		if errors.As(err, &invalid) {
			return nil, jsonrpc.InvalidParams(string(invalid))
		}
		return nil, err
	}
	defer m.resources.release(prepared.PreparationID)
	isDefaultWorkspace := strings.TrimSpace(cwd) == ""
	createdWorkspace := ""
	if isDefaultWorkspace {
		workspaces := filepath.Join(m.deps.ProfileDir, "workspaces")
		if err := os.MkdirAll(workspaces, 0o700); err != nil {
			return nil, err
		}
		cwd = filepath.Join(workspaces, defaultWorkspaceID())
		if err := os.Mkdir(cwd, 0o700); err != nil {
			return nil, err
		}
		createdWorkspace = cwd
	}
	supportsImages := configuration.ModelConfig.SupportsImages != nil && *configuration.ModelConfig.SupportsImages
	// 普通会话由引擎创建并返回 ID，上报在创建成功后复用它。
	// 点名能力需要提前拿 ID，必须走 PrepareSession 同时准备引擎目录。
	preparedID := ""
	// 能力的 creating 已经做完：之后失败要给它发 released，让它丢掉为这个会话准备的东西
	var creatingScope *CapabilityScope
	engineStarted := false
	// 会话没建成：引擎没碰过工作区时里面只有能力在 creating 阶段写的文件，一起删；引擎写过文件就保留，只删空目录
	abandon := func(activated string) {
		if activated != "" {
			_ = m.deps.Engine.DestroySession(ctx, activated)
			m.resources.release(activated)
		} else if preparedID != "" {
			_, _ = m.deps.Engine.DeleteSession(ctx, preparedID)
		}
		if creatingScope != nil && m.deps.Capabilities != nil {
			_ = m.deps.Capabilities.Revoke(ctx, creatingScope.ID, true, creatingScope)
		}
		if createdWorkspace != "" && !engineStarted {
			_ = os.RemoveAll(createdWorkspace)
		} else if createdWorkspace != "" {
			_ = os.Remove(createdWorkspace)
		}
	}
	if capabilities != nil {
		id, err := m.deps.Engine.PrepareSession(ctx)
		if err != nil {
			abandon("")
			return nil, err
		}
		if id == "" {
			abandon("")
			return nil, jsonrpc.InvalidParamsData(map[string]any{"reason": "capability_unavailable"})
		}
		preparedID = id
		// 点名的 lifecycle 能力先准备它自己的文件（设计能力建画布、下载模板），应答里补充的负载并进会话记录
		merged, err := m.deps.Capabilities.Create(ctx, CapabilityScope{ID: preparedID, Cwd: cwd, Capabilities: capabilities}, mode, supportsImages)
		if err != nil {
			abandon("")
			return nil, err
		}
		if merged != nil {
			capabilities = merged
		}
		creatingScope = &CapabilityScope{ID: preparedID, Cwd: cwd, Capabilities: capabilities}
	}
	scope := CapabilityScope{ID: preparedID, Cwd: cwd, Capabilities: capabilities}
	resourceConfig := m.resources.decorate(prepared.Config, prepared.Preferences, scope)
	engineStarted = true
	created, err := m.deps.Engine.CreateSession(ctx, engine.CreateSessionParams{SessionID: preparedID, Cwd: cwd, Model: configuration.Model, ModelConfig: configuration.ModelConfig, PermissionMode: mode, ExpertID: expertID, ResourceConfig: resourceConfig, PreloadTools: m.resources.preloadTools(resourceConfig, scope)})
	if err != nil {
		abandon("")
		return nil, err
	}
	if m.deps.Closing() {
		abandon(created.SessionID)
		return nil, errors.New("Runtime is shutting down")
	}
	if !isDefaultWorkspace {
		_ = m.deps.Local.SetLastWorkspace(cwd)
	}
	now := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	revision := resourceConfig.Revision
	ids := m.resources.ids(resourceConfig)
	preferences := prepared.Preferences
	one := int64(1)
	two := int64(2)
	info := &store.SessionInfo{ID: created.SessionID, ProjectID: projectID, Cwd: cwd, Model: modelID, ExpertID: created.ExpertID, ResourceRevision: &revision, ResourceIDs: &ids, ResourcePreferences: &preferences, ResourcePreferencesRevision: &one, SkillSelectionVersion: &two, Thinking: &selectedThinking, Mode: mode, Status: "created", CreatedAt: now, UpdatedAt: now, Files: []store.FileChange{}}
	if isDefaultWorkspace {
		flag := true
		info.IsDefaultWorkspace = &flag
	}
	if created.ContextWindow > 0 {
		info.Context = &store.Context{Used: 0, Window: created.ContextWindow}
	}
	if capabilities != nil {
		info.Capabilities = &capabilities
	}
	if _, err := m.deps.Store.Create(info); err != nil {
		abandon(created.SessionID)
		return nil, err
	}
	if err := m.deps.Reporting.Register(info, false); err != nil {
		abandon(created.SessionID)
		_ = m.deps.Store.Delete(created.SessionID)
		return nil, err
	}
	stored, _ := m.deps.Store.Live(created.SessionID)
	m.mu.Lock()
	live := newLiveSession(stored, PhaseReady)
	live.capabilitySupportsImages = boolPtr(supportsImages)
	live.modelConfigStale = m.stale(configuration, &selectedThinking)
	m.sessions[stored.ID] = live
	m.deps.Clients.Watch(stored.ID, client)
	m.resources.adopt(live, prepared, resourceConfig, created.Resources)
	m.mu.Unlock()
	m.resources.queue(ctx, live)
	m.rememberModel(modelID)
	response := map[string]any{"cwd": cwd, "isDefaultWorkspace": isDefaultWorkspace, "model": modelID, "thinking": selectedThinking, "contextWindow": nil}
	if created.ExpertID != "" {
		response["expertId"] = created.ExpertID
	}
	if created.ContextWindow > 0 {
		response["contextWindow"] = created.ContextWindow
	}
	if projectID != "" {
		response["projectId"] = projectID
	}
	if capabilities != nil {
		response["capabilities"] = capabilities
	}
	return map[string]any{"sessionId": stored.ID, "modes": ModeState(mode), "_meta": response}, nil
}

// LoadSession 载入会话：恢复引擎实例，回放一页历史。
func (m *Manager) LoadSession(ctx context.Context, id string, client Client) (map[string]any, error) {
	if err := m.deps.Store.Prepare(id); err != nil {
		return nil, err
	}
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	m.watch(s, client)
	if err := m.ensureActive(ctx, s); err != nil {
		m.mu.Lock()
		tolerated := s.connectorError != "" || s.workspaceError != ""
		if tolerated {
			m.resources.notify(s)
		}
		m.mu.Unlock()
		if !tolerated {
			return nil, err
		}
	}
	limit := 100.0
	page, err := m.deps.Store.Page(id, store.PageOptions{Limit: &limit})
	if err != nil {
		return nil, err
	}
	if m.deps.Clients.Snapshots(client) {
		for _, message := range page.Messages {
			toolCalls := map[string]*store.ToolCall{}
			for _, part := range message.Parts {
				if part.Type == "tool_call" {
					if tool, ok := page.ToolCalls[part.ToolCallID]; ok {
						toolCalls[part.ToolCallID] = m.clientTool(tool)
					}
				}
			}
			client.Notify("_monkeyai/session/message", map[string]any{"sessionId": id, "message": message, "toolCalls": toolCalls, "eventSeq": page.EventSeq})
		}
	} else {
		for _, message := range page.Messages {
			canvasNodes := []store.Part{}
			for _, part := range message.Parts {
				if part.Type == "canvas_node" {
					canvasNodes = append(canvasNodes, part)
				}
			}
			replay := func(update Update, extra map[string]any) {
				meta := map[string]any{"messageId": message.ID, "messageAt": message.At, "eventSeq": page.EventSeq, "replay": true, "messageCanvasNodes": canvasNodes}
				for k, v := range extra {
					meta[k] = v
				}
				client.Notify("session/update", map[string]any{"sessionId": id, "update": update, "_meta": meta})
			}
			for i := range message.Parts {
				part := &message.Parts[i]
				switch part.Type {
				case "canvas_node":
					continue
				case "tool_call":
					if tool, ok := page.ToolCalls[part.ToolCallID]; ok {
						replay(toolCallUpdate(tool, true), toolOutputMeta(tool))
					}
				case "file":
					replay(Update{"sessionUpdate": "user_message_chunk", "content": map[string]any{"type": "resource_link", "uri": part.URI, "name": part.Name}}, nil)
				case "compaction":
					replay(compactionUpdate(part, message.ID), nil)
				case "error":
					replay(errorUpdate(part), nil)
				default:
					kind := "agent_message_chunk"
					if part.Type == "thought" {
						kind = "agent_thought_chunk"
					} else if message.Role == "user" {
						kind = "user_message_chunk"
					}
					value := ""
					if part.Text != nil {
						value = *part.Text
					}
					replay(textChunk(kind, value), nil)
				}
			}
		}
	}
	m.mu.Lock()
	mode := s.stored.Mode
	m.mu.Unlock()
	var nextCursor any
	if page.OlderCursor != nil {
		nextCursor = *page.OlderCursor
	}
	return map[string]any{"modes": ModeState(mode), "_meta": map[string]any{"eventSeq": page.EventSeq, "history": map[string]any{"hasMore": page.OlderCursor != nil, "nextCursor": nextCursor}}}, nil
}

// CloseSession 关闭会话：拒绝待处理的审批、销毁引擎实例、从内存移除。
func (m *Manager) CloseSession(ctx context.Context, id string) error {
	if m.oneShots.Has(id) {
		m.oneShots.release(ctx, id)
		return nil
	}
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		m.mu.Unlock()
		return nil
	}
	active := isActive(s)
	m.pauseQueue(s, false)
	if s.submission != nil {
		s.submission.abort(errors.New("Session closed"))
	}
	setPhase(s, PhaseClosing, m.log)
	m.resources.onClosing(s)
	busy := m.busy(s)
	isChild := s.stored.Parent != nil
	scope := ScopeOf(s)
	m.mu.Unlock()
	if m.deps.Capabilities != nil {
		if err := m.deps.Capabilities.Revoke(ctx, id, false, &scope); err != nil {
			m.log("capability revoke failed: " + err.Error())
		}
	}
	// 等待中的审批以拒绝收尾，引擎那边不会永久挂起。子会话在引擎里不是独立实例，不向引擎取消或销毁
	m.approvals.Drain(ctx, id)
	if busy && !isChild {
		_, _ = m.deps.Engine.Cancel(ctx, id)
	}
	if active {
		_ = m.deps.Engine.DestroySession(ctx, id)
	}
	m.mu.Lock()
	m.resources.onClosed(s)
	if m.deps.Store.HasPending(id) || m.deps.Reporting.HasPending(id) {
		m.finishTurn(s, &engine.TurnStopped{SessionID: id, StopReason: "interrupted"})
	}
	m.deps.Store.Release(id)
	delete(m.sessions, id)
	m.mu.Unlock()
	m.deps.Clients.Forget(id)
	return nil
}

// DeleteSession 删除会话：先关闭，再让引擎删掉它自己的持久化目录。
func (m *Manager) DeleteSession(ctx context.Context, id string) error {
	m.mu.Lock()
	child := false
	if s := m.sessions[id]; s != nil {
		child = s.stored.Parent != nil
	} else if info, _ := m.deps.Store.Get(id); info != nil {
		child = info.Parent != nil
	}
	m.mu.Unlock()
	if err := m.CloseSession(ctx, id); err != nil {
		return err
	}
	if m.deps.Closing() || child {
		return nil
	}
	if err := m.deps.EnsureEngine(ctx); err != nil {
		m.log(fmt.Sprintf("session %s: engine-side delete failed: %v", id, err))
		return nil
	}
	deleted, err := m.deps.Engine.DeleteSession(ctx, id)
	if err != nil {
		m.log(fmt.Sprintf("session %s: engine-side delete failed: %v", id, err))
	} else if !deleted {
		m.log(fmt.Sprintf("session %s: engine has no sessionDelete capability, its own session data is kept", id))
	}
	return nil
}

// CloseAll 关停时所有会话并发收尾。
func (m *Manager) CloseAll(ctx context.Context) {
	m.mu.Lock()
	var ids []string
	for id := range m.sessions {
		ids = append(ids, id)
	}
	m.mu.Unlock()
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); m.oneShots.closeAll(ctx) }()
	for _, id := range ids {
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			_ = m.CloseSession(ctx, id)
		}(id)
	}
	wg.Wait()
}

// ---------- 一轮对话 ----------

func (m *Manager) busy(s *LiveSession) bool {
	return s.turn != nil || s.stored.Status == "running" || m.deps.Store.HasPending(s.stored.ID)
}

func (m *Manager) currentSubmission(s *LiveSession, sub *submission) error {
	if sub.automatic {
		if queue, err := m.deps.Store.Queue(s.stored.ID); err == nil && queue.Paused {
			sub.abort(errors.New("queue paused"))
		}
	}
	if sub.aborted() {
		return context.Cause(sub.ctx)
	}
	if m.deps.Closing() || s.phase == PhaseClosing || m.sessions[s.stored.ID] != s || s.submission != sub {
		return errors.New("Session closed")
	}
	return nil
}

func (m *Manager) prepareInput(ctx context.Context, s *LiveSession, text string, files []store.QueuedAttachment, sub *submission) error {
	// 用户点名的技能（"/名字"）：先确认它启用且只有一个，资源准备完再核对没变，发送前等它在引擎里就绪
	requested, err := m.requestedSkill(s, text)
	if err != nil {
		return err
	}
	if err := m.resources.prepareSkills(sub.ctx, s); err != nil {
		return err
	}
	if requested != nil {
		prepared, err := m.requestedSkill(s, text)
		if err != nil {
			return err
		}
		if !requested.same(prepared) {
			return errors.New("技能已变化，请重新选择")
		}
	}
	if err := m.ensureActive(sub.ctx, s); err != nil {
		return err
	}
	m.mu.Lock()
	if err := m.currentSubmission(s, sub); err != nil {
		m.mu.Unlock()
		return err
	}
	problem := s.connectorError
	if problem == "" {
		problem = m.resources.ruleProblem(s)
	}
	cwd := s.stored.Cwd
	m.mu.Unlock()
	if problem != "" {
		return errors.New(problem)
	}
	for _, file := range files {
		info, err := os.Stat(filepath.Join(cwd, filepath.FromSlash(file.Path)))
		if err != nil || !info.Mode().IsRegular() {
			return errors.New("attachment_unavailable: " + file.Name)
		}
	}
	if requested != nil {
		m.markPreparing(s, sub)
		if err := m.waitForRequestedSkill(sub.ctx, s, text, requested.version); err != nil {
			return err
		}
	}
	m.mu.Lock()
	task := s.resourceTask
	m.mu.Unlock()
	if task != nil {
		select {
		case <-task:
		case <-sub.ctx.Done():
			return context.Cause(sub.ctx)
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.currentSubmission(s, sub); err != nil {
		return err
	}
	problem = s.resourceError
	if problem == "" {
		problem = s.connectorError
	}
	if problem == "" {
		problem = m.resources.ruleProblem(s)
	}
	if problem != "" {
		return errors.New(problem)
	}
	if requested != nil {
		m.mu.Unlock()
		again, err := m.requestedSkill(s, text)
		m.mu.Lock()
		if err != nil {
			return err
		}
		if !requested.same(again) {
			return errors.New("技能已变化，请重新选择")
		}
		return m.currentSubmission(s, sub)
	}
	return nil
}

// ---------- 显式技能调用 ----------

// skillCommandPattern 认消息开头的 "/名字"（与 TS 内核一致）：名字里不含空白、斜杠与反斜杠
var skillCommandPattern = regexp.MustCompile(`^\s*/([^\s/\\]+)(?:\s|$)`)

// requestedSkill 是用户点名要用的技能：专家固定的技能只记名字与专家版本，别的记启用的资源 id 与版本
type requestedSkill struct {
	name    string
	ids     []string
	version string
}

func (r *requestedSkill) same(other *requestedSkill) bool {
	return other != nil && r.name == other.name && r.version == other.version && slices.Equal(r.ids, other.ids)
}

// requestedSkill 解析消息开头的显式技能调用。没点名（或名字不是任何技能）返回 nil，消息照常发；
// 点名了就按会话的启用偏好在专家固定技能、本机资源库与服务端目录里找：不可直接使用、没启用或暂不可用、
// 同名的启用了多个，都报错——用户点名要的技能不能悄悄当普通消息送给引擎。
func (m *Manager) requestedSkill(s *LiveSession, text string) (*requestedSkill, error) {
	match := skillCommandPattern.FindStringSubmatch(text)
	if match == nil {
		return nil, nil
	}
	name := strings.ToLower(match[1])
	m.mu.Lock()
	expert := s.resourceExpert
	expertID := s.stored.ExpertID
	preferences := m.resources.preferences(s)
	m.mu.Unlock()
	if expert == nil && expertID != "" {
		// 从磁盘恢复、还没激活的会话（关闭后再发消息）还没装上专家：按会话记着的专家去资源库取，和激活时一样，
		// 不然专家固定的技能会被当成普通可选技能，按"未启用"误拒。专家现在用不了就不在这里下结论，交给激活报出原因
		compiled, err := m.deps.Library.Expert(expertID)
		if err != nil || compiled == nil {
			return nil, nil
		}
		expert = compiled
	}
	if expert != nil {
		for _, skill := range expert.Skills {
			if strings.ToLower(skill.Name) != name {
				continue
			}
			if skill.Invokable != nil && !*skill.Invokable {
				return nil, errors.New("此技能不能直接使用：" + skill.Name)
			}
			return &requestedSkill{name: skill.Name, version: expert.Version}, nil
		}
	}
	type candidate struct {
		id, command, version string
		usable               bool
	}
	var candidates []candidate
	known := map[string]bool{}
	for _, skill := range m.deps.Library.Snapshot().Skills {
		known[skill.ID] = true
		command := skill.Name
		if skill.CommandName != "" {
			command = skill.CommandName
		}
		candidates = append(candidates, candidate{id: skill.ID, command: command, version: skill.Version, usable: skill.Error == "" && (skill.Invokable == nil || *skill.Invokable)})
	}
	if m.deps.Resources != nil {
		for _, skill := range m.deps.Resources.ServerSkills() {
			id := "skill/server/" + skill.ID
			if known[id] {
				continue
			}
			command := skill.Name
			if skill.CommandName != nil {
				command = *skill.CommandName
			}
			candidates = append(candidates, candidate{id: id, command: command, version: skill.Version, usable: skill.Invokable == nil || *skill.Invokable})
		}
	}
	matched := false
	var selected []candidate
	for _, item := range candidates {
		if strings.ToLower(item.command) != name {
			continue
		}
		matched = true
		if preferences.Enabled[item.id] && item.usable {
			selected = append(selected, item)
		}
	}
	if !matched {
		return nil, nil
	}
	if len(selected) == 0 {
		return nil, errors.New("技能未启用或暂不可用：" + match[1])
	}
	if len(selected) > 1 {
		return nil, errors.New("有多个同名技能，请只启用其中一个：" + match[1])
	}
	return &requestedSkill{name: selected[0].command, ids: []string{selected[0].id}, version: selected[0].version}, nil
}

// markPreparing 把提交标成准备中并广播队列：等技能就绪可能要几秒，界面要显示"准备中"而不是已发出
func (m *Manager) markPreparing(s *LiveSession, sub *submission) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if sub.preparing || s.submission != sub {
		return
	}
	sub.preparing = true
	m.notifyQueue(s)
}

// waitForRequestedSkill 等点名的技能真的能用：资源准备是异步的，显式的 "/技能" 不能在技能还没就绪时当普通文字漏过去。
// 以引擎的 skill/list 与资源快照为准；期间技能的选择或版本变了就报错让用户重选；最多等 20 秒。
func (m *Manager) waitForRequestedSkill(ctx context.Context, s *LiveSession, text string, version string) error {
	deadline := time.Now().Add(20 * time.Second)
	for {
		if ctx.Err() != nil {
			return context.Cause(ctx)
		}
		skill, err := m.requestedSkill(s, text)
		if err != nil {
			return err
		}
		if skill == nil {
			return errors.New("技能已变化，请重新选择")
		}
		if version == "" {
			version = skill.version
		}
		if version != skill.version {
			return errors.New("技能已变化，请重新选择")
		}
		available, err := m.deps.Engine.ListSkills(ctx, s.stored.ID)
		if err != nil {
			return err
		}
		current, err := m.requestedSkill(s, text)
		if err != nil {
			return err
		}
		if !skill.same(current) {
			return errors.New("技能已变化，请重新选择")
		}
		snapshot, err := m.deps.Engine.ListResources(ctx, s.stored.ID)
		if err != nil {
			return err
		}
		versions := map[string]string{}
		for _, compiled := range m.deps.Library.Snapshot().Skills {
			versions[compiled.ID] = compiled.Version
		}
		var records []engine.ResourceItem
		for _, item := range snapshot.Items {
			if item.Kind == "skill" && (slices.Contains(skill.ids, item.ID) || (item.Source == "active_expert" && item.Name == skill.name)) {
				records = append(records, item)
			}
		}
		ready := false
		if len(skill.ids) > 0 {
			ready = true
			for _, id := range skill.ids {
				found := false
				for _, item := range records {
					if item.ID == id && item.Enabled && item.Available && item.Version == versions[id] {
						found = true
					}
				}
				if !found {
					ready = false
				}
			}
		} else {
			for _, item := range records {
				if item.Source == "active_expert" && item.Enabled && item.Available && item.Name == skill.name {
					ready = true
				}
			}
		}
		m.mu.Lock()
		var revision int64
		if s.stored.ResourceRevision != nil {
			revision = *s.stored.ResourceRevision
		}
		m.mu.Unlock()
		listed := false
		for _, item := range available {
			if strings.EqualFold(item.Name, skill.name) {
				listed = true
			}
		}
		if ready && snapshot.Revision >= revision && listed {
			return nil
		}
		if len(records) > 0 {
			stuck := true
			for _, item := range records {
				if item.Status != "failed" && item.Status != "disabled" && item.Reason != "workflow_internal" {
					stuck = false
				}
			}
			if stuck {
				return errors.New("技能暂不可用：" + skill.name)
			}
		}
		if !time.Now().Before(deadline) {
			return errors.New("技能仍在准备，请稍后重试：" + skill.name)
		}
		select {
		case <-time.After(30 * time.Millisecond):
		case <-ctx.Done():
			return context.Cause(ctx)
		}
	}
}

func (m *Manager) startPrompt(ctx context.Context, s *LiveSession, text string, files []AttachmentSource, sub *submission, saved []store.QueuedAttachment, canvasNodes []store.CanvasNodeRef) (*activeTurn, error) {
	m.mu.Lock()
	if m.busy(s) {
		m.mu.Unlock()
		return nil, &engine.RPCError{Code: -32000, Message: "Session is busy"}
	}
	cwd := s.stored.Cwd
	m.mu.Unlock()
	var stagedFiles *staged
	attachments := saved
	if saved == nil {
		var err error
		stagedFiles, err = stageAttachments(cwd, files)
		if err != nil {
			return nil, err
		}
		attachments = stagedFiles.references
	}
	discard := func() {
		if stagedFiles != nil && !sub.submitted {
			stagedFiles.discard()
		}
	}
	if err := m.prepareInput(ctx, s, text, attachments, sub); err != nil {
		discard()
		return nil, err
	}
	if m.deps.Capabilities != nil {
		if err := m.deps.Capabilities.Resume(ctx, s.stored.ID); err != nil {
			discard()
			return nil, err
		}
	}
	command := ""
	if requested, err := m.requestedSkill(s, text); err == nil && requested != nil {
		command = requested.name
	}
	m.mu.Lock()
	if err := m.currentSubmission(s, sub); err != nil {
		m.mu.Unlock()
		discard()
		return nil, err
	}
	if m.busy(s) {
		m.mu.Unlock()
		discard()
		return nil, &engine.RPCError{Code: -32000, Message: "Session is busy"}
	}
	if m.deps.Reporting.HasPending(s.stored.ID) {
		m.mu.Unlock()
		discard()
		return nil, errors.New("reporting_turn_pending")
	}
	// 统计上下文先提交；失败时输入还未发送，不能留下结果待确认的队列占位。
	input := reporting.Input{Kind: "prompt", Attachments: len(attachments), CanvasNodes: len(canvasNodes)}
	if err := m.beginReport(s, input, command); err != nil {
		m.mu.Unlock()
		discard()
		return nil, err
	}
	if err := m.markDispatching(s, sub); err != nil {
		if rollbackErr := m.deps.Reporting.Rejected(s.stored.ID); rollbackErr != nil {
			m.log("reporting unsent input rollback: " + rollbackErr.Error())
		}
		m.mu.Unlock()
		discard()
		return nil, err
	}
	turn := newTurn()
	s.turn = turn
	s.streamed = ""
	// 上一轮记下的错误不能带进这一轮
	s.errorReason = ""
	if s.phase == PhaseReady {
		setPhase(s, PhaseRunning, m.log)
	}
	m.writeState(s, store.StatePatch{"status": "running"}, false)
	m.unarchive(s)
	m.mu.Unlock()
	err := m.deps.Engine.SendMessage(ctx, s.stored.ID, attachmentMessage(text, attachments, canvasNodes))
	m.mu.Lock()
	defer m.mu.Unlock()
	if err != nil {
		if s.turn == turn {
			var rpcErr *engine.RPCError
			if errors.As(err, &rpcErr) && strings.Contains(strings.ToLower(rpcErr.Message), "busy") {
				if reportErr := m.deps.Reporting.Rejected(s.stored.ID); reportErr != nil {
					m.log("reporting rejected turn: " + reportErr.Error())
				}
				s.turn = nil
				turn.reject(err)
				m.writeState(s, store.StatePatch{"status": "running"}, false)
			} else {
				reason := "error"
				if sub.aborted() {
					reason = "interrupted"
				}
				m.finishTurn(s, &engine.TurnStopped{SessionID: s.stored.ID, StopReason: reason, Error: err.Error()})
			}
		}
		discard()
		return nil, err
	}
	m.notifyUser(s, sub.id)
	return turn, nil
}

func (m *Manager) unarchive(s *LiveSession) {
	if s.stored.ArchivedAt == "" {
		return
	}
	eventSeq, err := m.deps.Store.SetState(s.stored.ID, store.StatePatch{"archivedAt": store.Delete}, false)
	if err != nil {
		return
	}
	m.deps.Clients.Broadcast("_monkeyai/session/state", map[string]any{"sessionId": s.stored.ID, "state": map[string]any{"archivedAt": nil}, "finish": false, "eventSeq": eventSeq})
}

func (m *Manager) markDispatching(s *LiveSession, sub *submission) error {
	if err := m.currentSubmission(s, sub); err != nil {
		return err
	}
	sub.preparing = false
	if sub.id != "" {
		// 队列消息的发送占位必须先落盘：引擎收下之后出队没存上、或者进程中途退出，都靠它认出"已发出、结果待确认"，
		// 不然同一条消息会在队首被再取出来发一遍（重复执行工具、重复扣额度）
		queue, err := m.deps.Store.Queue(s.stored.ID)
		if err != nil {
			return err
		}
		next := queue.Clone()
		next.DispatchingID = sub.id
		for i := range next.Messages {
			if next.Messages[i].ID == sub.id {
				if sub.steer {
					next.Messages[i].Steer = &store.QueueSteer{State: "pending", Order: m.deps.Store.Sequence(s.stored.ID)}
				} else {
					next.Messages[i].Steer = nil
				}
			}
		}
		if err := m.storeQueue(s, next); err != nil {
			return err
		}
	}
	sub.submitted = true
	return nil
}

// Prompt 发一轮输入。
func (m *Manager) Prompt(ctx context.Context, id string, blocks []map[string]any, client Client) (*PromptResponse, error) {
	if m.deps.Closing != nil && m.deps.Closing() {
		return nil, errors.New("Runtime is shutting down")
	}
	if m.oneShots.Has(id) {
		var parts []string
		for _, block := range blocks {
			if block["type"] == "text" {
				if value, _ := block["text"].(string); value != "" {
					parts = append(parts, value)
				}
			}
		}
		return m.oneShots.prompt(ctx, id, strings.Join(parts, "\n"), client)
	}
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	queue, err := m.deps.Store.Queue(id)
	if err != nil {
		m.mu.Unlock()
		return nil, err
	}
	if s.submission != nil || m.busy(s) || (!queue.Paused && len(queue.Messages) > 0) {
		m.mu.Unlock()
		return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "session is busy"}
	}
	m.deps.Clients.Watch(s.stored.ID, client)
	var textParts []string
	var files []AttachmentSource
	for _, block := range blocks {
		switch block["type"] {
		case "text":
			if value, _ := block["text"].(string); value != "" {
				textParts = append(textParts, value)
			}
		case "resource_link":
			uri, _ := block["uri"].(string)
			name, _ := block["name"].(string)
			if strings.HasPrefix(uri, "file:") {
				path, err := fileURLToPath(uri)
				if err != nil {
					m.mu.Unlock()
					return nil, &jsonrpc.Error{Code: -32000, Message: "attachment_not_local: " + name}
				}
				files = append(files, AttachmentSource{Name: name, Path: path})
			} else if uri != "" {
				textParts = append(textParts, "@"+uri)
			}
		}
	}
	textValue := strings.Join(textParts, "\n")
	if strings.TrimSpace(textValue) == "" && len(files) == 0 {
		m.mu.Unlock()
		return nil, jsonrpc.InvalidParams("empty_prompt")
	}
	subCtx, cancel := context.WithCancelCause(context.Background())
	sub := &submission{ctx: subCtx, abort: cancel}
	s.submission = sub
	m.mu.Unlock()
	m.approvals.Deliver(s.stored.ID)
	turn, err := m.startPrompt(ctx, s, textValue, files, sub, nil, nil)
	m.mu.Lock()
	if s.submission == sub {
		s.submission = nil
	}
	m.mu.Unlock()
	if err != nil {
		if sub.aborted() {
			return &PromptResponse{StopReason: "cancelled"}, nil
		}
		if strings.HasPrefix(err.Error(), "attachment_") {
			return nil, &jsonrpc.Error{Code: -32000, Message: err.Error()}
		}
		return nil, err
	}
	<-turn.done
	if turn.err != nil {
		return nil, turn.err
	}
	return turn.response, nil
}

// Cancel 停止当前轮次。
func (m *Manager) Cancel(ctx context.Context, id string) error {
	if m.oneShots.Has(id) {
		m.oneShots.cancel(ctx, id)
		return nil
	}
	s, err := m.must(id)
	if err != nil {
		return err
	}
	m.mu.Lock()
	if s.stored.Parent != nil {
		m.mu.Unlock()
		return m.cancelChild(ctx, s)
	}
	m.pauseQueue(s, true)
	for _, edit := range s.queueEdits {
		if edit.saving {
			edit.cancelled = true
		}
	}
	if s.submission != nil {
		s.submission.abort(errors.New("cancelled"))
	}
	if m.deps.Capabilities != nil {
		m.mu.Unlock()
		if err := m.deps.Capabilities.Stop(ctx, id); err != nil {
			m.log("capability stop failed: " + err.Error())
		}
		m.mu.Lock()
	}
	if s.submission != nil && !s.submission.submitted && s.turn == nil && !m.busy(s) {
		m.writeState(s, store.StatePatch{"status": "interrupted"}, true)
		m.mu.Unlock()
		return nil
	}
	if s.cancelling != nil {
		pending := s.cancelling
		m.mu.Unlock()
		<-pending
		return nil
	}
	if !m.busy(s) {
		m.mu.Unlock()
		return nil
	}
	done := make(chan struct{})
	s.cancelling = done
	m.mu.Unlock()
	_, err = m.deps.Engine.Cancel(ctx, s.stored.ID)
	m.mu.Lock()
	if s.cancelling == done {
		s.cancelling = nil
	}
	m.mu.Unlock()
	close(done)
	return err
}

// StopForArchive 把归档当作会话级停止：暂停队列、终止当前轮次，并停止它启动的后台命令和子代理。
func (m *Manager) StopForArchive(ctx context.Context, id string) error {
	if err := m.Cancel(ctx, id); err != nil {
		return err
	}
	s, err := m.must(id)
	if err != nil {
		return err
	}
	m.mu.Lock()
	active := isActive(s)
	tasks := []store.Task{}
	if s.stored.Tasks != nil {
		for _, task := range *s.stored.Tasks {
			if task.Status == "running" && (task.Type == "process" || task.Background) {
				tasks = append(tasks, task)
			}
		}
	}
	m.mu.Unlock()
	if active {
		for _, task := range tasks {
			var stopErr error
			if task.Type == "process" {
				_, stopErr = m.deps.Engine.CancelTask(ctx, id, task.ID)
			} else if task.AgentID != "" {
				_, stopErr = m.deps.Engine.CancelSubagent(ctx, id, task.AgentID)
			}
			if stopErr != nil {
				var rpcErr *engine.RPCError
				if errors.As(stopErr, &rpcErr) {
					return &jsonrpc.Error{Code: rpcErr.Code, Message: rpcErr.Message}
				}
				return stopErr
			}
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if !stopAllTasks(s.stored, time.Now().UnixMilli()) {
		return nil
	}
	for _, task := range tasks {
		if task.Type == "agent" && task.SessionID != "" {
			if child := m.sessions[task.SessionID]; child != nil {
				m.finishChild(child, "interrupted", "")
			}
		}
	}
	m.writeState(s, store.StatePatch{"tasks": tasksOf(s.stored)}, false)
	return nil
}

func (m *Manager) cancelChild(ctx context.Context, child *LiveSession) error {
	m.mu.Lock()
	parent := m.sessions[child.stored.Parent.SessionID]
	var task *store.Task
	if parent != nil && parent.stored.Tasks != nil {
		for i := range *parent.stored.Tasks {
			item := &(*parent.stored.Tasks)[i]
			if item.Type == "agent" && item.SessionID == child.stored.ID {
				task = item
			}
		}
	}
	if parent == nil || task == nil || task.Status != "running" {
		m.mu.Unlock()
		return nil
	}
	if !task.Background {
		m.mu.Unlock()
		return m.Cancel(ctx, parent.stored.ID)
	}
	agentID := task.AgentID
	active := isActive(parent)
	m.mu.Unlock()
	if agentID == "" || !active {
		return nil
	}
	if _, err := m.deps.Engine.CancelSubagent(ctx, parent.stored.ID, agentID); err != nil {
		var rpcErr *engine.RPCError
		if errors.As(err, &rpcErr) {
			return &jsonrpc.Error{Code: rpcErr.Code, Message: rpcErr.Message}
		}
		return err
	}
	return nil
}

// finishTurn 收尾一轮；锁内。
func (m *Manager) finishTurn(s *LiveSession, info *engine.TurnStopped) {
	if err := m.finishReport(s, info); err != nil {
		m.log("reporting finish: " + err.Error())
		m.pauseQueue(s, false)
	}
	if m.restartPending {
		go m.ApplyConfigChange(context.Background())
	}
	turn := s.turn
	s.turn = nil
	if s.phase == PhaseRunning {
		setPhase(s, PhaseReady, m.log)
	}
	workspace.ForgetIndex(s.stored.Cwd)
	m.unconfirmSteers(s)
	if info.StopReason != "complete" {
		m.pauseQueue(s, false)
	}
	status := "idle"
	switch info.StopReason {
	case "interrupted":
		status = "interrupted"
	case "error":
		status = "error"
	}
	patch := store.StatePatch{"status": status}
	if status == "error" {
		reason := store.EngineErrorReason(info.Error)
		if reason == "" {
			reason = "turn failed"
		}
		patch["lastError"] = reason
		patch["lastErrorInTranscript"] = reason == s.errorReason
	} else {
		patch["lastError"] = store.Delete
		patch["lastErrorInTranscript"] = store.Delete
	}
	if info.ContextUsed != nil && info.ContextWindow != nil && *info.ContextWindow > 0 {
		patch["context"] = store.Context{Used: *info.ContextUsed, Window: *info.ContextWindow}
	}
	m.writeState(s, patch, true)
	s.streamed = ""
	m.deps.Store.Flush(s.stored.ID)
	for _, child := range m.childrenLocked(s.stored.ID) {
		if s.stored.Tasks == nil {
			continue
		}
		for _, task := range *s.stored.Tasks {
			if task.SessionID == child.stored.ID && !task.Background {
				m.finishChild(child, "interrupted", "")
			}
		}
	}
	if info.StopReason == "complete" {
		go m.kickQueue(s, "")
	}
	if turn == nil {
		return
	}
	if info.StopReason == "error" {
		message := info.Error
		if message == "" {
			message = "turn failed"
		}
		if strings.HasPrefix(message, "attachment_") {
			turn.reject(&jsonrpc.Error{Code: -32000, Message: message})
		} else {
			turn.reject(errors.New(message))
		}
		return
	}
	stopReason := "end_turn"
	switch info.StopReason {
	case "interrupted":
		stopReason = "cancelled"
	case "max_turns":
		stopReason = "max_turn_requests"
	}
	response := &PromptResponse{StopReason: stopReason, Usage: json.RawMessage("null")}
	if u := info.Usage; u != nil {
		input := int64(0)
		if u.InputTokens != nil {
			input = *u.InputTokens
		}
		output := int64(0)
		if u.OutputTokens != nil {
			output = *u.OutputTokens
		}
		var cachedRead, cachedWrite any
		if u.CacheReadInputTokens != nil {
			cachedRead = *u.CacheReadInputTokens
		}
		if u.CacheCreationInputTokens != nil {
			cachedWrite = *u.CacheCreationInputTokens
		}
		response.Usage = map[string]any{"inputTokens": input, "outputTokens": output, "totalTokens": input + output, "cachedReadTokens": cachedRead, "cachedWriteTokens": cachedWrite}
	}
	turn.resolve(response)
}
