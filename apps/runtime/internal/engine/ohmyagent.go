/**
 * [INPUT]: 依赖OhMyAgent 子进程公开 JSON-RPC 协议。
 * [OUTPUT]: 新建和恢复透传统一摘要生成开关，补齐并发实时更新并跟踪活动会话；提供有界的引擎调用与类型化事件；资源快照先比较配置修订，再比较执行器内状态版本；取消预算为引擎等待收尾留出余量；预分配会话 ID 与创建分摊整次新建的预算，迟到的预分配回复会被回收；支持异步会话标题及独立返回容器标题，新建与恢复共享初始化预算；手动停止后台任务只更新宿主状态，不触发模型续跑；审批与提问撤回时清理请求索引。 新建和恢复显式协商 Goal 与确认恢复，转发目标更新及轮次快照。
 * [POS]: 客户端引擎适配器；不属于 vendor 引擎实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

// OhMyAgent 引擎适配器：拉起 `ohmyagent --stdio`，把它的 JSON-RPC 方法和通知映射到 Engine 接口。

const (
	readyTimeout = 20 * time.Second
	// 销毁、切模式、审批回复：引擎假死时不能拖住关停和界面
	quickTimeout = 5 * time.Second
	// 轮次取消会在引擎内部等待最多 5 秒收尾；宿主需给排队和回执投递留出余量。
	cancelTimeout = 10 * time.Second
	// 资源更新与查询；发消息不设超时，靠取消结束。
	slowTimeout = 30 * time.Second
	// 预分配会话 ID：只建目录，但回复要排在别的会话的事件流后面才轮得上。它和创建同属一次新建
	// （整次新建的预算是 150 秒），用 quickTimeout 会让引擎一拥塞就在第一步把整个操作判死；
	// 给这一步 30 秒，剩下的预算留给创建本身。
	prepareSessionTimeout = 30 * time.Second
	// 新建与恢复都要校验专家资源并初始化工具；调用方的 context 仍限定剩余总预算。
	sessionInitTimeout = 120 * time.Second
	// 手动压缩要跑一次完整的摘要模型调用
	compactTimeout = 180 * time.Second
	// 引擎自身 shutdownGrace 是 5s，宿主预算要严格大于它
	stopTimeout = 6 * time.Second
)

// RuntimeSecretEnv 是运行时自己的凭据，不能进入任何子进程及它们再拉起的工具（不变量 5）。
var RuntimeSecretEnv = []string{"MONKEYAI_DATA_KEY", "MONKEYAI_ACCESS_TOKEN", "MONKEYAI_MEDIA_API_KEY", "MONKEYAI_MEDIA_BASE_URL"}

// Options 配置适配器。
type Options struct {
	// Bin 是二进制路径；缺省按 MONKEYAI_OHMYAGENT_BIN → PATH → ~/.local/bin → ~/go/bin 查找
	Bin string
	// Args 是命令前缀参数（测试用）
	Args []string
	// ProfileDir 是账号的 profile 目录；引擎数据目录是 <profileDir>/runtime/ohmyagent
	ProfileDir string
	// PermissionMode 是进程级默认权限模式
	PermissionMode string
	ReadyTimeout   time.Duration
	CreateTimeout  time.Duration
	// AdditionalDirectories 是引擎可访问的额外目录（设置页的工作区授权）
	AdditionalDirectories func() []string
	// Env 是额外注入引擎子进程的环境变量
	Env map[string]string
}

// FindBin 找 ohmyagent 可执行文件。
func FindBin(explicit string) (string, error) {
	name := "ohmyagent"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	var candidates []string
	if explicit != "" {
		candidates = append(candidates, explicit)
	}
	if fromEnv := os.Getenv("MONKEYAI_OHMYAGENT_BIN"); fromEnv != "" {
		candidates = append(candidates, fromEnv)
	}
	for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
		candidates = append(candidates, filepath.Join(dir, name))
	}
	if home, err := os.UserHomeDir(); err == nil {
		candidates = append(candidates, filepath.Join(home, ".local", "bin", "ohmyagent"), filepath.Join(home, "go", "bin", "ohmyagent"))
	}
	for _, candidate := range candidates {
		if _, err := os.Stat(candidate); err == nil {
			return candidate, nil
		}
	}
	return "", errors.New("找不到 ohmyagent 可执行文件：设置 MONKEYAI_OHMYAGENT_BIN 或放到 PATH 里")
}

// OhMyAgent 是引擎适配器。
type OhMyAgent struct {
	toolSummaryMu       sync.Mutex
	toolSummaryRPC      *rpc
	toolSummarySessions map[string]bool
	toolSummaryOverride *bool
	opts                Options
	Bin                 string
	EngineDir           string
	mu                  sync.Mutex
	info                *Info
	rpc                 *rpc
	handlers            Handlers
	// interactions：审批/提问 request id → 会话 id
	interactions map[string]string
	snapshots    map[string]*ResourceSnapshot
	// abandonedCreates：超时放弃、但引擎可能还在建的会话
	abandonedCreates map[string]chan struct{}
	// prepareTimeout：预分配预算，零值用 prepareSessionTimeout（测试里缩短）
	prepareTimeout time.Duration
}

// NewOhMyAgent 建适配器；找不到二进制时报错。
func NewOhMyAgent(opts Options) (*OhMyAgent, error) {
	bin, err := FindBin(opts.Bin)
	if err != nil {
		return nil, err
	}
	e := &OhMyAgent{opts: opts, Bin: bin, EngineDir: filepath.Join(opts.ProfileDir, "runtime", "ohmyagent"), interactions: map[string]string{}, snapshots: map[string]*ResourceSnapshot{}, abandonedCreates: map[string]chan struct{}{}}
	if err := e.materialize(); err != nil {
		return nil, err
	}
	return e, nil
}

// Handlers 返回回调登记处；在 Start 之前登记。
func (e *OhMyAgent) Handlers() *Handlers { return &e.handlers }

// Info 是启动后的引擎身份；未启动时为 nil。
func (e *OhMyAgent) Info() *Info {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.info
}

func (e *OhMyAgent) materialize() error {
	mode := e.opts.PermissionMode
	if mode == "" {
		mode = "auto"
	}
	var dirs []string
	if e.opts.AdditionalDirectories != nil {
		dirs = e.opts.AdditionalDirectories()
	}
	return MaterializeSettings(e.opts.ProfileDir, mode, dirs)
}

func (e *OhMyAgent) log(line string) {
	for _, handler := range e.handlers.Log {
		handler(line)
	}
}

// Start 拉起引擎并等 system/ready。
func (e *OhMyAgent) Start(ctx context.Context) (*Info, error) {
	if err := e.materialize(); err != nil {
		return nil, err
	}
	e.mu.Lock()
	e.snapshots = map[string]*ResourceSnapshot{}
	e.mu.Unlock()
	env := os.Environ()
	filtered := env[:0:0]
	for _, entry := range env {
		name := entry
		if index := strings.IndexByte(entry, '='); index >= 0 {
			name = entry[:index]
		}
		// Windows 上环境变量名不分大小写：按不分大小写的方式认，免得 Monkeyai_Data_Key 这样的写法漏过去（与 discovery 的探测子进程一致）
		secret := false
		for _, forbidden := range RuntimeSecretEnv {
			if sameEnvName(name, forbidden) {
				secret = true
			}
		}
		if _, override := e.opts.Env[name]; override || secret || sameEnvName(name, "OHMYAGENT_CONFIG_DIR") {
			continue
		}
		filtered = append(filtered, entry)
	}
	for name, value := range e.opts.Env {
		filtered = append(filtered, name+"="+value)
	}
	filtered = append(filtered, "OHMYAGENT_CONFIG_DIR="+e.EngineDir)
	args := append(append([]string{}, e.opts.Args...), "--stdio")
	ready := make(chan *Info, 1)
	var current *rpc
	var once sync.Once
	exited := make(chan int, 1)
	current, err := spawn(e.Bin, args, filtered,
		func(exchange Exchange) {
			if e.isCurrent(current) {
				for _, handler := range e.handlers.Message {
					handler(exchange)
				}
			}
		},
		func(method string, params json.RawMessage, message json.RawMessage) {
			if method == "system/ready" {
				var value struct {
					Version         any   `json:"version"`
					ProtocolVersion any   `json:"protocolVersion"`
					Capabilities    []any `json:"capabilities"`
				}
				_ = json.Unmarshal(params, &value)
				info := &Info{Name: "ohmyagent", Version: stringify(value.Version), ProtocolVersion: stringify(value.ProtocolVersion)}
				for _, capability := range value.Capabilities {
					if s, ok := capability.(string); ok {
						info.Capabilities = append(info.Capabilities, s)
					}
				}
				once.Do(func() { ready <- info })
				return
			}
			if !e.isCurrent(current) {
				return
			}
			var header struct {
				SessionID any `json:"session_id"`
			}
			_ = json.Unmarshal(params, &header)
			// 资源状态有自己的通道，不是会话历史
			if sessionID, ok := header.SessionID.(string); ok && method != "session/resources/changed" {
				for _, handler := range e.handlers.Message {
					handler(Exchange{SessionID: sessionID, Direction: "in", Message: message})
				}
			}
			e.dispatch(method, params)
		},
		func(line string) { e.log(line) },
		func(code int) {
			exited <- code
			e.mu.Lock()
			if e.rpc != current {
				e.mu.Unlock()
				return
			}
			e.rpc = nil
			e.interactions = map[string]string{}
			e.snapshots = map[string]*ResourceSnapshot{}
			e.abandonedCreates = map[string]chan struct{}{}
			e.info = nil
			e.mu.Unlock()
			for _, handler := range e.handlers.Exit {
				handler(code)
			}
		},
	)
	if err != nil {
		return nil, err
	}
	e.mu.Lock()
	e.rpc = current
	e.mu.Unlock()
	timeout := e.opts.ReadyTimeout
	if timeout <= 0 {
		timeout = readyTimeout
	}
	select {
	case info := <-ready:
		e.mu.Lock()
		e.info = info
		e.mu.Unlock()
		return info, nil
	case code := <-exited:
		return nil, fmt.Errorf("engine exited before ready (code %d)", code)
	case <-time.After(timeout):
		// 卡在启动的进程不能留成孤儿，也不能被下一次 start 的引用覆盖
		e.mu.Lock()
		if e.rpc == current {
			e.rpc = nil
		}
		e.mu.Unlock()
		current.kill()
		return nil, errors.New("engine ready timeout")
	case <-ctx.Done():
		current.kill()
		return nil, ctx.Err()
	}
}

func (e *OhMyAgent) isCurrent(r *rpc) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.rpc == r
}

// Stop 关 stdin 等引擎自己退出；超时就杀。
func (e *OhMyAgent) Stop() {
	e.mu.Lock()
	current := e.rpc
	e.mu.Unlock()
	if current == nil {
		return
	}
	current.close()
	select {
	case <-current.exited:
	case <-time.After(stopTimeout):
		current.kill()
		<-current.exited
	}
}

func stringify(value any) string {
	switch v := value.(type) {
	case nil:
		return ""
	case string:
		return v
	case float64:
		return fmt.Sprintf("%v", v)
	}
	data, _ := json.Marshal(value)
	return string(data)
}

func (e *OhMyAgent) dispatch(method string, raw json.RawMessage) {
	var params map[string]any
	_ = json.Unmarshal(raw, &params)
	sessionID := stringify(params["session_id"])
	switch method {
	case "session/resources/changed":
		var snapshot ResourceSnapshot
		if err := json.Unmarshal(raw, &snapshot); err != nil {
			return
		}
		remembered := e.rememberResources(sessionID, &snapshot)
		for _, handler := range e.handlers.ResourcesChanged {
			handler(sessionID, remembered)
		}
	case "event/stream":
		var event Event
		if err := json.Unmarshal(raw, &event); err != nil {
			return
		}
		for _, handler := range e.handlers.Event {
			handler(&event)
		}
	case "permission/request":
		requestID := stringify(params["request_id"])
		e.mu.Lock()
		e.interactions[requestID] = sessionID
		e.mu.Unlock()
		var input json.RawMessage
		var value struct {
			Input json.RawMessage `json:"input"`
		}
		_ = json.Unmarshal(raw, &value)
		input = value.Input
		request := &PermissionRequest{RequestID: requestID, SessionID: sessionID, Tool: stringify(params["tool"]), Input: input}
		if toolCallID := stringify(params["tool_call_id"]); toolCallID != "" {
			request.ToolCallID = toolCallID
		}
		for _, handler := range e.handlers.Permission {
			handler(request)
		}
	case "delivery/request":
		var request DeliveryRequest
		if json.Unmarshal(raw, &request) != nil || request.RequestID == "" || request.SessionID == "" || request.ToolCallID == "" {
			return
		}
		for _, handler := range e.handlers.Delivery {
			handler(&request)
		}
	case "skill/prepare":
		var request SkillPrepareRequest
		if json.Unmarshal(raw, &request) != nil || request.RequestID == "" || request.SessionID == "" || request.SkillID == "" {
			return
		}
		for _, handler := range e.handlers.PrepareSkill {
			handler(request)
		}
	case "question/request":
		requestID := stringify(params["request_id"])
		e.mu.Lock()
		e.interactions[requestID] = sessionID
		e.mu.Unlock()
		var value struct {
			Questions []json.RawMessage `json:"questions"`
		}
		_ = json.Unmarshal(raw, &value)
		questions := value.Questions
		if questions == nil {
			questions = []json.RawMessage{}
		}
		for _, handler := range e.handlers.Question {
			handler(&QuestionRequest{RequestID: requestID, SessionID: sessionID, Questions: questions})
		}
	case "permission/cancelled", "question/cancelled":
		requestID := stringify(params["request_id"])
		e.mu.Lock()
		delete(e.interactions, requestID)
		e.mu.Unlock()
		for _, handler := range e.handlers.RequestCancelled {
			handler(RequestCancelled{RequestID: requestID, SessionID: sessionID, Reason: stringify(params["reason"])})
		}
	case "goal/updated", "goal/cleared":
		var value struct {
			Goal json.RawMessage `json:"goal"`
		}
		if json.Unmarshal(raw, &value) == nil && len(value.Goal) != 0 {
			for _, handler := range e.handlers.GoalChanged {
				handler(sessionID, value.Goal)
			}
		}
	case "turn/started":
		for _, handler := range e.handlers.TurnStarted {
			handler(sessionID, stringify(params["source"]))
		}
	case "turn/stopped":
		info := &TurnStopped{SessionID: sessionID, StopReason: stringify(params["stop_reason"])}
		if errText, ok := params["error"].(string); ok {
			info.Error = errText
		}
		var value struct {
			Goal                 json.RawMessage       `json:"goal"`
			Usage                *Usage                `json:"usage"`
			ScheduleVerification *ScheduleVerification `json:"schedule_verification"`
			SubagentUsage        *Usage                `json:"subagent_usage"`
			ContextUsed          *int64                `json:"context_used"`
			ContextWindow        *int64                `json:"context_window"`
		}
		if json.Unmarshal(raw, &value) == nil {
			info.ScheduleVerification = value.ScheduleVerification
		}
		info.Goal = value.Goal
		info.Usage = value.Usage
		info.SubagentUsage = value.SubagentUsage
		info.ContextUsed = value.ContextUsed
		info.ContextWindow = value.ContextWindow
		for _, handler := range e.handlers.TurnStopped {
			handler(info)
		}
	case "events/dropped":
		count, _ := params["count"].(float64)
		for _, handler := range e.handlers.Dropped {
			handler(int(count))
		}
	default:
		e.log("unknown notification: " + method)
	}
}

func (e *OhMyAgent) live() (*rpc, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.rpc == nil {
		return nil, errors.New("engine is not running")
	}
	return e.rpc, nil
}

func (e *OhMyAgent) rememberResources(id string, value *ResourceSnapshot) *ResourceSnapshot {
	e.mu.Lock()
	defer e.mu.Unlock()
	previous := e.snapshots[id]
	if previous != nil && (previous.Revision > value.Revision || (previous.Revision == value.Revision && previous.StateVersion >= value.StateVersion)) {
		return previous
	}
	snapshot := &ResourceSnapshot{Revision: value.Revision, StateVersion: value.StateVersion, Items: value.Items, CapabilityIndex: value.CapabilityIndex}
	if snapshot.Items == nil {
		snapshot.Items = []ResourceItem{}
	}
	e.snapshots[id] = snapshot
	return snapshot
}

var strayActive = regexp.MustCompile(`^Session already active: `)

// IsStrayInstance 判断引擎拒绝 resume 是因为同一个 id 在它那边还活着或正在建。
func IsStrayInstance(err error) bool {
	var rpcErr *RPCError
	return errors.As(err, &rpcErr) && strayActive.MatchString(rpcErr.Message)
}

// CreateSession 新建或恢复会话。
func (e *OhMyAgent) CreateSession(ctx context.Context, params CreateSessionParams) (*Session, error) {
	if !e.Info().Has("sessionResources") {
		return nil, errors.New("引擎不支持会话资源配置，请重新构建最新版 OhMyAgent")
	}
	timeout := e.opts.CreateTimeout
	if timeout <= 0 {
		timeout = sessionInitTimeout
	}
	id := params.Resume
	if id == "" {
		id = params.SessionID
	}
	if id != "" {
		if err := e.settleAbandonedCreate(id); err != nil {
			return nil, err
		}
	}
	current, err := e.live()
	if err != nil {
		return nil, err
	}
	request := map[string]any{"resource_config": params.ResourceConfig, "interactive": true, "execution_mode": "interactive"}
	if params.ForkSource != "" {
		if !e.Info().Has("sessionForkPrefix") {
			return nil, errors.New("fork_engine_unsupported")
		}
		if !e.Info().Has("historicalChatFork") {
			return nil, errors.New("fork_engine_unsupported")
		}
		request["fork"] = map[string]any{"session_id": params.ForkSource, "cursor": params.ForkCursor, "completed": params.ForkCompleted, "at": params.ForkAt, "digest": params.ForkDigest}
	}
	e.toolSummaryMu.Lock()
	if e.toolSummaryOverride != nil {
		request["tool_use_summaries"] = *e.toolSummaryOverride
	} else if params.ToolUseSummaries != nil {
		request["tool_use_summaries"] = *params.ToolUseSummaries
	}
	e.toolSummaryMu.Unlock()
	var hostCapabilities []string
	if e.Info().Has("prepareSkill") {
		hostCapabilities = append(hostCapabilities, "prepareSkill")
	}
	if e.Info().Has("presentFiles") {
		hostCapabilities = append(hostCapabilities, "presentFiles")
	}
	if params.GoalMode && e.Info().Has("goalMode") {
		hostCapabilities = append(hostCapabilities, "goalMode")
		request["goal_resume_policy"] = "confirm"
	}
	if len(hostCapabilities) > 0 {
		request["host_capabilities"] = hostCapabilities
	}
	if params.SessionID != "" {
		request["session_id"] = params.SessionID
	}
	// resume 也要带上 cwd：引擎自己记着这个会话当初的目录，不覆盖的话项目换了文件夹之后它还会回到旧路径
	if params.Resume != "" {
		request["resume"] = params.Resume
	}
	if params.Cwd != "" {
		request["cwd"] = params.Cwd
	}
	if params.Model != "" {
		request["model"] = params.Model
	}
	if params.PermissionMode != "" {
		request["permission_mode"] = params.PermissionMode
	}
	if params.ModelConfig != nil {
		request["model_config"] = params.ModelConfig
	}
	if len(params.PreloadTools) > 0 {
		seen := map[string]bool{}
		var unique []string
		for _, tool := range params.PreloadTools {
			if !seen[tool] {
				seen[tool] = true
				unique = append(unique, tool)
			}
		}
		request["preload_tools"] = unique
	}
	if params.ExpertID != "" {
		request["expert_id"] = params.ExpertID
	}
	late := make(chan LateReply, 1)
	result, err := current.call(ctx, "session/create", request, "", callOptions{timeout: timeout, onLate: func(reply LateReply) { late <- reply }})
	if err != nil {
		// 超时和取消一样会留下一个引擎可能还在建的实例：迟到的成功回复一到就销毁它，不然它没人跟踪，同一 id 也再 resume 不了
		var timeoutErr *TimeoutError
		if errors.As(err, &timeoutErr) || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			e.abandonCreate(current, id, late)
		}
		return nil, err
	}
	var value struct {
		ToolUseSummaries  *bool             `json:"tool_use_summaries"`
		Goal              json.RawMessage   `json:"goal"`
		GoalModeAvailable bool              `json:"goal_mode_available"`
		SessionID         string            `json:"session_id"`
		Model             string            `json:"model"`
		ContextWindow     *int64            `json:"context_window"`
		Resumed           bool              `json:"resumed"`
		ExpertID          string            `json:"expert_id"`
		Resources         *ResourceSnapshot `json:"resources"`
	}
	if err := json.Unmarshal(result, &value); err != nil {
		return nil, err
	}
	actualSummaries := true
	if setting, ok := request["tool_use_summaries"].(bool); ok {
		actualSummaries = setting
	}
	if value.ToolUseSummaries != nil {
		actualSummaries = *value.ToolUseSummaries
	}
	if err := e.finishSummaryCreation(ctx, current, value.SessionID, actualSummaries); err != nil {
		return nil, errors.Join(err, e.DestroySession(context.Background(), value.SessionID))
	}
	session := &Session{Goal: value.Goal, GoalModeAvailable: value.GoalModeAvailable, SessionID: value.SessionID, Model: value.Model, Resumed: value.Resumed, ExpertID: value.ExpertID}
	if value.ContextWindow != nil {
		session.ContextWindow = *value.ContextWindow
	}
	if value.Resources != nil {
		session.Resources = e.rememberResources(value.SessionID, value.Resources)
	}
	return session, nil
}

// abandonCreate：超时放弃的创建不能就此不管，迟到的成功回复一到就销毁那个实例。
func (e *OhMyAgent) abandonCreate(current *rpc, id string, late chan LateReply) {
	done := make(chan struct{})
	if id != "" {
		e.mu.Lock()
		e.abandonedCreates[id] = done
		e.mu.Unlock()
	}
	go func() {
		defer func() {
			close(done)
			if id != "" {
				e.mu.Lock()
				if e.abandonedCreates[id] == done {
					delete(e.abandonedCreates, id)
				}
				e.mu.Unlock()
			}
		}()
		reply := <-late
		if reply.Err != nil || !e.isCurrent(current) {
			return
		}
		sessionID := id
		if sessionID == "" {
			var value struct {
				SessionID string `json:"session_id"`
			}
			_ = json.Unmarshal(reply.Result, &value)
			sessionID = value.SessionID
		}
		if sessionID == "" {
			return
		}
		e.log(fmt.Sprintf("session/create for %s answered after the runtime gave up; destroying the stray instance", sessionID))
		if err := e.DestroySession(context.Background(), sessionID); err != nil {
			e.log(fmt.Sprintf("stray session %s could not be destroyed: %v", sessionID, err))
		}
	}()
}

func (e *OhMyAgent) settleAbandonedCreate(id string) error {
	e.mu.Lock()
	pending := e.abandonedCreates[id]
	e.mu.Unlock()
	if pending == nil {
		return nil
	}
	wait := e.opts.CreateTimeout
	if wait <= 0 || wait > slowTimeout {
		wait = slowTimeout
	}
	select {
	case <-pending:
		return nil
	case <-time.After(wait):
		return errors.New("引擎仍在恢复这个会话，请稍后重试")
	}
}

// PrepareSession 预分配会话 ID 和引擎目录；显式 session_id 必须来自此接口。
func (e *OhMyAgent) PrepareSession(ctx context.Context) (string, error) {
	if !e.Info().Has("session/generate_id") {
		return "", &RPCError{Code: -32601, Message: "引擎不支持预生成会话 ID，请更新引擎"}
	}
	current, err := e.live()
	if err != nil {
		return "", err
	}
	late := make(chan LateReply, 1)
	timeout := prepareSessionTimeout
	if e.prepareTimeout > 0 {
		timeout = e.prepareTimeout
	}
	result, err := current.call(ctx, "session/generate_id", map[string]any{}, "", callOptions{timeout: timeout, onLate: func(reply LateReply) { late <- reply }})
	if err != nil {
		// 超时和取消都会留下一个引擎可能已经建好的预分配目录：它连 ID 都还没交给任何人，
		// 没人在它上面建会话，也不会被回收，只能等迟到的回复告诉我们 ID 再删掉
		var timeoutErr *TimeoutError
		if errors.As(err, &timeoutErr) || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			e.abandonPreparation(current, late)
		}
		return "", err
	}
	var value struct {
		SessionID string `json:"session_id"`
	}
	_ = json.Unmarshal(result, &value)
	return value.SessionID, nil
}

// abandonPreparation：放弃等待的预分配拿不到 ID，等迟到的成功回复送上门来再删掉那个空目录。
// 条目带着 onLate 留在等待表里，回复到达或引擎退出（finish 会给未结束的等待补一个错误）时都会被派发，
// 所以这个协程最长活到引擎进程结束，不会一直等下去。
func (e *OhMyAgent) abandonPreparation(current *rpc, late chan LateReply) {
	go func() {
		reply := <-late
		if reply.Err != nil || !e.isCurrent(current) {
			return
		}
		var value struct {
			SessionID string `json:"session_id"`
		}
		_ = json.Unmarshal(reply.Result, &value)
		if value.SessionID == "" {
			return
		}
		e.log(fmt.Sprintf("session/generate_id answered after the runtime gave up; deleting the stray preallocation %s", value.SessionID))
		deleted, err := e.DeleteSession(context.Background(), value.SessionID)
		if err != nil {
			e.log(fmt.Sprintf("stray preallocation %s could not be deleted: %v", value.SessionID, err))
		} else if !deleted {
			e.log(fmt.Sprintf("stray preallocation %s could not be deleted: engine has no sessionDelete capability", value.SessionID))
		}
	}()
}

// UpdateResources 热更新会话的资源配置。
func (e *OhMyAgent) UpdateResources(ctx context.Context, sessionID string, config *ResourceConfig) error {
	current, err := e.live()
	if err != nil {
		return err
	}
	_, err = current.call(ctx, "session/resources/update", map[string]any{"session_id": sessionID, "resource_config": config}, "", callOptions{timeout: slowTimeout})
	return err
}

// ListResources 查询会话资源的实际生效状态。
func (e *OhMyAgent) ListResources(ctx context.Context, sessionID string) (*ResourceSnapshot, error) {
	current, err := e.live()
	if err != nil {
		return nil, err
	}
	result, err := current.call(ctx, "session/resources/list", map[string]any{"session_id": sessionID}, "", callOptions{timeout: slowTimeout})
	if err != nil {
		return nil, err
	}
	var snapshot ResourceSnapshot
	if err := json.Unmarshal(result, &snapshot); err != nil {
		return nil, err
	}
	return e.rememberResources(sessionID, &snapshot), nil
}

// SkillCommand 是引擎里当前可调用的技能。
type SkillCommand struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

// ListSkills 列出会话里可用的技能。
func (e *OhMyAgent) ListSkills(ctx context.Context, sessionID string) ([]SkillCommand, error) {
	current, err := e.live()
	if err != nil {
		return nil, err
	}
	result, err := current.call(ctx, "skill/list", map[string]any{"session_id": sessionID}, "", callOptions{timeout: slowTimeout})
	if err != nil {
		return nil, err
	}
	var value struct {
		Skills []SkillCommand `json:"skills"`
	}
	_ = json.Unmarshal(result, &value)
	return value.Skills, nil
}

// SendMessage 发一条用户输入；不设超时，靠取消结束。
func (e *OhMyAgent) SendMessage(ctx context.Context, sessionID, message string) error {
	current, err := e.live()
	if err != nil {
		return err
	}
	params := map[string]any{"session_id": sessionID, "message": message}
	_, err = current.call(ctx, "session/sendMessage", params, sessionID, callOptions{})
	return err
}

// Steer 在轮次进行中插入一条输入。
func (e *OhMyAgent) Steer(ctx context.Context, sessionID, message string) error {
	if !e.Info().Has("session/steer") {
		return &RPCError{Code: -32601, Message: "引擎不支持立即发送，请更新引擎"}
	}
	current, err := e.live()
	if err != nil {
		return err
	}
	_, err = current.call(ctx, "session/steer", map[string]any{"session_id": sessionID, "message": message}, sessionID, callOptions{})
	return err
}

// Cancel 停止当前轮次。
func (e *OhMyAgent) Cancel(ctx context.Context, sessionID string) (bool, error) {
	current, err := e.live()
	if err != nil {
		return false, err
	}
	result, err := current.call(ctx, "cancel", map[string]any{"session_id": sessionID}, sessionID, callOptions{timeout: cancelTimeout})
	if err != nil {
		return false, err
	}
	var value struct {
		Stopped bool `json:"stopped"`
	}
	_ = json.Unmarshal(result, &value)
	return value.Stopped, nil
}

// DestroySession 销毁引擎里的会话实例。
func (e *OhMyAgent) DestroySession(ctx context.Context, sessionID string) error {
	e.toolSummaryMu.Lock()
	defer e.toolSummaryMu.Unlock()
	current, err := e.live()
	if err != nil {
		return err
	}
	_, err = current.call(ctx, "session/destroy", map[string]any{"session_id": sessionID}, sessionID, callOptions{timeout: quickTimeout})
	if err == nil {
		delete(e.toolSummarySessions, sessionID)
	}
	e.mu.Lock()
	delete(e.snapshots, sessionID)
	e.mu.Unlock()
	return err
}

// DeleteSession 永久删除引擎自己的会话数据；引擎没有 sessionDelete 能力时返回 false。
func (e *OhMyAgent) DeleteSession(ctx context.Context, sessionID string) (bool, error) {
	e.toolSummaryMu.Lock()
	defer e.toolSummaryMu.Unlock()
	if !e.Info().Has("sessionDelete") {
		return false, nil
	}
	current, err := e.live()
	if err != nil {
		return false, err
	}
	if _, err := current.call(ctx, "session/delete", map[string]any{"session_id": sessionID}, "", callOptions{timeout: slowTimeout}); err != nil {
		return false, err
	}
	e.mu.Lock()
	delete(e.snapshots, sessionID)
	e.mu.Unlock()
	delete(e.toolSummarySessions, sessionID)
	return true, nil
}

// SwitchMode 切换权限模式。
func (e *OhMyAgent) SwitchMode(ctx context.Context, sessionID, mode string) (string, error) {
	current, err := e.live()
	if err != nil {
		return "", err
	}
	result, err := current.call(ctx, "session/switchMode", map[string]any{"session_id": sessionID, "permission_mode": mode}, sessionID, callOptions{timeout: quickTimeout})
	if err != nil {
		return "", err
	}
	var value struct {
		PermissionMode string `json:"permission_mode"`
	}
	_ = json.Unmarshal(result, &value)
	return value.PermissionMode, nil
}

// SwitchModel 给会话换模型。
func (e *OhMyAgent) SwitchModel(ctx context.Context, sessionID, model string, config *ModelConfig) (string, int64, error) {
	current, err := e.live()
	if err != nil {
		return "", 0, err
	}
	request := map[string]any{"session_id": sessionID, "model": model}
	if config != nil {
		request["model_config"] = config
	}
	result, err := current.call(ctx, "session/switchModel", request, "", callOptions{timeout: slowTimeout})
	if err != nil {
		return "", 0, err
	}
	var value struct {
		Model         string `json:"model"`
		ContextWindow int64  `json:"context_window"`
	}
	_ = json.Unmarshal(result, &value)
	return value.Model, value.ContextWindow, nil
}

func (e *OhMyAgent) GenerateContentTitle(ctx context.Context, sessionID, prompt string) (string, error) {
	if !e.Info().Has("contentTitle") {
		return "", &RPCError{Code: -32601, Message: "引擎不支持容器标题生成，请更新引擎"}
	}
	current, err := e.live()
	if err != nil {
		return "", err
	}
	raw, err := current.call(ctx, "session/generateTitle", map[string]any{"session_id": sessionID, "prompt": prompt, "content_only": true}, sessionID, callOptions{timeout: slowTimeout})
	if err != nil {
		return "", err
	}
	var result struct {
		Title string `json:"title"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return "", err
	}
	return result.Title, nil
}

// GenerateTitle 仅触发异步标题生成，结果沿用 session_summary 事件。
func (e *OhMyAgent) GenerateTitle(ctx context.Context, sessionID, prompt string) error {
	if !e.Info().Has("session/generateTitle") {
		return &RPCError{Code: -32601, Message: "引擎不支持独立生成标题，请更新引擎"}
	}
	current, err := e.live()
	if err != nil {
		return err
	}
	_, err = current.call(ctx, "session/generateTitle", map[string]any{"session_id": sessionID, "prompt": prompt}, sessionID, callOptions{timeout: quickTimeout})
	return err
}

// Compact 手动压缩上下文。
func (e *OhMyAgent) Compact(ctx context.Context, sessionID string) (contextUsed, contextWindow *int64, err error) {
	if !e.Info().Has("session/compact") {
		return nil, nil, &RPCError{Code: -32601, Message: "引擎不支持压缩上下文，请更新引擎"}
	}
	current, err := e.live()
	if err != nil {
		return nil, nil, err
	}
	result, err := current.call(ctx, "session/compact", map[string]any{"session_id": sessionID}, sessionID, callOptions{timeout: compactTimeout})
	if err != nil {
		var timeoutErr *TimeoutError
		if errors.As(err, &timeoutErr) {
			_, _ = e.Cancel(ctx, sessionID)
		}
		return nil, nil, err
	}
	var value struct {
		ContextUsed   *int64 `json:"context_used"`
		ContextWindow *int64 `json:"context_window"`
	}
	_ = json.Unmarshal(result, &value)
	return value.ContextUsed, value.ContextWindow, nil
}

// GetTask 查询一个运行时任务。
func (e *OhMyAgent) GetTask(ctx context.Context, sessionID, taskID string) (*Task, error) {
	if !e.Info().Has("taskControl") {
		return nil, &RPCError{Code: -32601, Message: "引擎不支持任务查询，请更新引擎"}
	}
	current, err := e.live()
	if err != nil {
		return nil, err
	}
	result, err := current.call(ctx, "task/get", map[string]any{"session_id": sessionID, "task_id": taskID}, "", callOptions{timeout: quickTimeout})
	if err != nil {
		return nil, err
	}
	var value struct {
		TaskID      string  `json:"task_id"`
		TaskType    string  `json:"task_type"`
		Status      string  `json:"status"`
		Subject     string  `json:"subject"`
		Description string  `json:"description"`
		Result      *string `json:"result"`
		StartedAt   *int64  `json:"started_at"`
		FinishedAt  *int64  `json:"finished_at"`
		ExitCode    *int64  `json:"exit_code"`
	}
	if err := json.Unmarshal(result, &value); err != nil {
		return nil, err
	}
	taskType := "process"
	if value.TaskType == "agent" {
		taskType = "agent"
	}
	return &Task{ID: value.TaskID, Type: taskType, Status: value.Status, Subject: value.Subject, Description: value.Description, Result: value.Result, StartedAt: value.StartedAt, FinishedAt: value.FinishedAt, ExitCode: value.ExitCode}, nil
}

func (e *OhMyAgent) stopCall(ctx context.Context, capability, method, message string, params map[string]any) (bool, error) {
	if !e.Info().Has(capability) {
		return false, &RPCError{Code: -32601, Message: message}
	}
	current, err := e.live()
	if err != nil {
		return false, err
	}
	result, err := current.call(ctx, method, params, "", callOptions{timeout: quickTimeout})
	if err != nil {
		return false, err
	}
	var value struct {
		Stopped bool `json:"stopped"`
	}
	_ = json.Unmarshal(result, &value)
	return value.Stopped, nil
}

// CancelTask 响应宿主手动停止：终态更新界面并通知模型确认，不自动重启被停任务。
func (e *OhMyAgent) CancelTask(ctx context.Context, sessionID, taskID string) (bool, error) {
	return e.stopCall(ctx, "taskControl", "task/cancel", "引擎不支持停止任务，请更新引擎", map[string]any{"session_id": sessionID, "task_id": taskID, "suppress_continuation": true})
}

// CancelSubagent 响应宿主手动停止，避免停止通知让父会话重新派活。
func (e *OhMyAgent) CancelSubagent(ctx context.Context, sessionID, agentID string) (bool, error) {
	return e.stopCall(ctx, "subagentControl", "subagent/cancel", "引擎不支持停止子代理，请更新引擎", map[string]any{"session_id": sessionID, "agent_id": agentID, "suppress_continuation": true})
}

// CancelTaskForArchive 只停止归档会话的后台工作，不请求模型确认。
func (e *OhMyAgent) CancelTaskForArchive(ctx context.Context, sessionID, taskID, agentID string) (bool, error) {
	if agentID != "" {
		return e.stopCall(ctx, "subagentControl", "subagent/cancel", "引擎不支持停止子代理，请更新引擎", map[string]any{"session_id": sessionID, "agent_id": agentID, "host_only": true})
	}
	return e.stopCall(ctx, "taskControl", "task/cancel", "引擎不支持停止任务，请更新引擎", map[string]any{"session_id": sessionID, "task_id": taskID, "host_only": true})
}

// SetThinking 修改会话的思考设置。
func (e *OhMyAgent) SetThinking(ctx context.Context, sessionID string, thinking Thinking) (*Thinking, error) {
	current, err := e.live()
	if err != nil {
		return nil, err
	}
	result, err := current.call(ctx, "session/setThinking", map[string]any{"session_id": sessionID, "enabled": thinking.Enabled, "effort": thinking.Effort}, sessionID, callOptions{timeout: quickTimeout})
	if err != nil {
		return nil, err
	}
	var value Thinking
	_ = json.Unmarshal(result, &value)
	return &value, nil
}

// RespondPermission 回复审批。
func (e *OhMyAgent) RespondPermission(ctx context.Context, requestID string, approved, remember bool) error {
	e.mu.Lock()
	sessionID := e.interactions[requestID]
	e.mu.Unlock()
	defer func() {
		e.mu.Lock()
		delete(e.interactions, requestID)
		e.mu.Unlock()
	}()
	current, err := e.live()
	if err != nil {
		return err
	}
	params := map[string]any{"request_id": requestID, "approved": approved}
	if remember && approved {
		params["remember"] = true
	}
	_, err = current.call(ctx, "permission/respond", params, sessionID, callOptions{timeout: quickTimeout})
	return err
}

// RespondQuestion 回复提问。
func (e *OhMyAgent) RespondQuestion(ctx context.Context, requestID string, answers []Answer, cancelled, invalidated bool) error {
	e.mu.Lock()
	sessionID := e.interactions[requestID]
	e.mu.Unlock()
	defer func() {
		e.mu.Lock()
		delete(e.interactions, requestID)
		e.mu.Unlock()
	}()
	current, err := e.live()
	if err != nil {
		return err
	}
	params := map[string]any{"request_id": requestID}
	if invalidated {
		params["invalidated"] = true
	} else if cancelled {
		params["cancelled"] = true
	} else {
		if answers == nil {
			answers = []Answer{}
		}
		params["answers"] = answers
	}
	_, err = current.call(ctx, "question/respond", params, sessionID, callOptions{timeout: quickTimeout})
	return err
}

// sameEnvName：Windows 上环境变量名不分大小写，其他平台区分。
func sameEnvName(a, b string) bool {
	if runtime.GOOS == "windows" {
		return strings.EqualFold(a, b)
	}
	return a == b
}
