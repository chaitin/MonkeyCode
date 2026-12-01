// [INPUT]: 依赖按引擎会话存活状态选择的设备定时工具、交付范围网关、引擎、会话存储、知识库范围网关、资源与上报依赖。
// [OUTPUT]: 组装 Manager，向临时会话注入父元数据存储；在索引锁外恢复历史，锁内登记会话与客户端，输入前刷新部署身份与专家展示语言。
// [POS]: session 的组合层。审批按会话元数据查找父控制端，待决交互变化广播摘要。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/knowledge"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"sync"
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
	SkillTools       func(string) *engine.MCPServer
	ExpertCandidates func(string) []engine.ExpertCandidate
	ScheduleTools    func(id string, adaptive, active bool) *engine.MCPServer
	Knowledge        *knowledge.Gateway
	Reporting        *reporting.Service
	Engine           *engine.OhMyAgent
	Store            *store.Store
	Library          *Library
	Models           *models.Registry
	Local            *store.LocalConfig
	ProfileDir       string
	Clients          *Registry
	APIKey           func() string
	Log              func(line string)
	EnsureEngine     func(ctx context.Context) error
	Closing          func() bool
	InteractionRPC   func(Client) bool
	Identity         func() string
	// Capabilities 把在线能力装进会话；为空时没有能力系统
	Capabilities *Capabilities
	// Resources 是账号资源目录（没登录时为 nil）；SyncCatalogs 立即同步一次服务端目录；ModelsCatalog 给出模型清单与目录是否就绪
	Resources     *resourcesync.ResourceSync
	SyncCatalogs  func(ctx context.Context)
	ModelsCatalog func() ([]CatalogResource, bool)
}

// Manager 管理内存里的会话。
type Manager struct {
	deps           Deps
	mu             sync.Mutex
	sessions       map[string]*LiveSession
	approvals      *ApprovalQueue
	resources      *Resources
	oneShots       *OneShots
	restartPending bool
	deliveryEvent  chan struct{}
}

// NewManager 建管理器并挂上引擎事件。
func NewManager(deps Deps) *Manager {
	m := &Manager{deps: deps, sessions: map[string]*LiveSession{}, deliveryEvent: make(chan struct{})}
	m.approvals = NewApprovalQueue(ApprovalDeps{
		Targets:         m.approvalTargets,
		Journal:         store.NewInteractions(deps.ProfileDir),
		InteractionRPC:  deps.InteractionRPC,
		InteractionHTTP: deps.Clients.InteractionHTTP,
		Alive:           deps.Clients.Alive,
		Exists:          func(id string) bool { info, _ := deps.Store.Metadata(id); return info != nil },
		Flush:           deps.Store.Flush,
		RespondPermission: func(ctx context.Context, requestID string, approved, remember bool) error {
			return deps.Engine.RespondPermission(ctx, requestID, approved, remember)
		},
		RespondQuestion: func(ctx context.Context, requestID string, answers []json.RawMessage, cancelled, invalidated bool) error {
			return deps.Engine.RespondQuestion(ctx, requestID, answers, cancelled, invalidated)
		},
		PendingChanged: m.notifyPendingChange,
		Log:            deps.Log,
	})
	m.resources = newResources(resourcesDeps{
		skillTools:       deps.SkillTools,
		expertCandidates: deps.ExpertCandidates,
		scheduleTools:    deps.ScheduleTools,
		knowledge:        deps.Knowledge,
		engine:           deps.Engine,
		library:          deps.Library,
		local:            deps.Local,
		profileDir:       deps.ProfileDir,
		closing:          deps.Closing,
		current:          func(s *LiveSession) bool { return m.sessions[s.stored.ID] == s },
		find:             func(id string) *LiveSession { return m.sessions[id] },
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
		writeState:    func(s *LiveSession, patch store.StatePatch) error { return m.writeState(s, patch, false) },
		reportTools:   m.discoverReportTools,
		broadcast:     deps.Clients.Broadcast,
		log:           deps.Log,
		apiKey:        deps.APIKey,
		identity:      deps.Identity,
		language:      deps.Clients.SessionLanguage,
		capabilities:  deps.Capabilities,
		resources:     deps.Resources,
		syncCatalogs:  deps.SyncCatalogs,
		modelsCatalog: deps.ModelsCatalog,
		supportsImages: func(s *LiveSession) bool {
			configuration, err := m.savedSessionConfig(s.stored.Model, s.stored.Thinking)
			return err == nil && configuration.ModelConfig.SupportsImages != nil && *configuration.ModelConfig.SupportsImages
		},
		lock:   func() { m.mu.Lock() },
		unlock: func() { m.mu.Unlock() },
	})
	m.oneShots = newOneShots(deps.Engine, deps.Log)
	m.oneShots.reporting = deps.Reporting
	m.oneShots.store = deps.Store
	m.bindEngine()
	return m
}

// Resources 是会话资源协调器。
func (m *Manager) Resources() *Resources { return m.resources }

func (m *Manager) log(line string) {
	if m.deps.Log == nil {
		return
	}
	m.deps.Log(line)
}

// 子会话的交互也交给父会话观察者；不投递给无关页面。
func (m *Manager) approvalTargets(id string) []Client {
	seen := map[Client]bool{}
	var targets []Client
	visited := map[string]bool{}
	for id != "" && !visited[id] {
		visited[id] = true
		for _, client := range m.deps.Clients.Controllers(id) {
			if !seen[client] {
				seen[client] = true
				targets = append(targets, client)
			}
		}
		info, err := m.deps.Store.Metadata(id)
		if err != nil || info == nil || info.Parent == nil {
			break
		}
		id = info.Parent.SessionID
	}
	return targets
}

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

// EngineActive 仅读取已载入的会话，不创建或恢复实例。
func (m *Manager) EngineActive(id string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	return s != nil && isActive(s)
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

/*
Subscribe 只登记观察者，不激活会话。

列表页要知道「哪条任务在等我确认」，而审批只投给观察者；用 session/load
订阅的代价是 ensureActive 会把引擎会话拉起来、重新排队资源，对一个只是
想在侧栏标个点的动作太重。这里只 watch，顺手把已经挂着的待决补发一次。
*/
func (m *Manager) Subscribe(id string, client Client) error {
	if err := m.deps.Store.Prepare(id); err != nil {
		return err
	}
	if err := m.requireSession(id); err != nil {
		return err
	}
	m.deps.Clients.Watch(id, client)
	m.approvals.Deliver(id)
	return nil
}

func (m *Manager) requireSession(id string) error {
	info, err := m.deps.Store.Live(id)
	if err != nil {
		return err
	}
	if info == nil {
		return jsonrpc.ResourceNotFound(id)
	}
	return nil
}

/*
PendingKind 是列表摘要里的「等你确认」标记。

空串表示没有待回答的交互。审批优先于提问：摘要里只有一个字段，
审批通常卡着更危险的那一步。
*/
func (m *Manager) PendingKind(id string) string {
	// 只有审批队列存在时才有待决交互；测试与早期初始化会构造没有它的 Manager。
	if m.approvals == nil {
		return ""
	}
	return m.approvals.PendingKind(id)
}

/*
notifyPendingChange 把待决状态的变化推给所有端。

只能发摘要字段，不能发请求本身：审批请求要求每个观察者应答，
而这里的目标是"让没在看的人知道有事"。真正要作答的端会在
watch 之后由 Deliver 收到完整请求。
*/
func (m *Manager) notifyPendingChange(sessionID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s := m.sessions[sessionID]; s != nil {
		m.notifySummary(s, nil)
	}
}

// must 在索引锁外加载历史，登记前重查实例与存储缓存，兼容并发关闭和删除。
func (m *Manager) must(id string) (*LiveSession, error) {
	for {
		m.mu.Lock()
		if live := m.sessions[id]; live != nil {
			m.mu.Unlock()
			return live, nil
		}
		if stored := m.deps.Store.CachedLive(id); stored != nil {
			defer m.mu.Unlock()
			return m.registerStored(stored), nil
		}
		m.mu.Unlock()
		stored, err := m.deps.Store.Live(id)
		if err != nil {
			return nil, err
		}
		if stored == nil {
			return nil, jsonrpc.ResourceNotFound(id)
		}
	}
}

// registerStored 只登记已载入的实例。调用方持有索引锁。
func (m *Manager) registerStored(stored *store.SessionInfo) *LiveSession {
	live := newLiveSession(stored, PhaseCreated)
	m.updateReportMetadata(stored)
	// 从磁盘恢复的会话（运行时重启、关闭后再打开）先按记着的专家装上：激活之前的 "/技能" 点名、资源面板、
	// 资源修改的校验（专家必需的工具不能关）都要知道它的专家；激活时还会按资源库再取一次。专家现在用不了就留空，交给激活报出原因
	if stored.ExpertID != "" && m.deps.Library != nil {
		if expert, err := m.deps.Library.Expert(stored.ExpertID); err == nil {
			live.resourceExpert = expert
		}
	}
	m.sessions[stored.ID] = live
	return live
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
