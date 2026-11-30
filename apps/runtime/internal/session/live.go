// [INPUT]: 依赖引擎实例、持久会话信息与取消同步原语。
// [OUTPUT]: 保存输入发起连接与临时展示回执归属；定义会话、含单段/多段引用快照的提交尝试、确认映射与取消屏障；记录专家切换占位，资源快照和服务键分别记录所属配置版本。
// [POS]: session 的内存状态；状态转换由管理器持锁执行。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"os"
	"sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// 内存中的会话：磁盘上的 SessionInfo 加上运行期状态。
// phase 是"会话现在处于什么阶段"的唯一真相；stored.status 是持久化的轮次状态，重启后仍在。

// Phase 是会话所处的阶段。
//
//	created    在内存里但引擎中没有实例（从磁盘恢复、引擎退出或销毁之后）
//	activating 正在引擎里创建或恢复实例
//	ready      引擎实例就绪，没有进行中的轮次
//	running    有轮次在进行
//	closing    正在关闭，之后从内存移除
type Phase string

const (
	PhaseCreated    Phase = "created"
	PhaseActivating Phase = "activating"
	PhaseReady      Phase = "ready"
	PhaseRunning    Phase = "running"
	PhaseClosing    Phase = "closing"
)

var transitions = map[Phase][]Phase{
	PhaseCreated:    {PhaseActivating, PhaseReady, PhaseClosing},
	PhaseActivating: {PhaseReady, PhaseCreated, PhaseClosing},
	PhaseReady:      {PhaseRunning, PhaseActivating, PhaseCreated, PhaseClosing},
	PhaseRunning:    {PhaseReady, PhaseCreated, PhaseClosing},
	PhaseClosing:    {},
}

// PromptResponse 是 session/prompt 的结果。
type PromptResponse struct {
	TurnStatus      string `json:"-"` // 本轮收尾时写入会话的状态，不读取下一轮可能已更新的状态。
	SchedulePreview string `json:"-"`
	StopReason      string `json:"stopReason"`
	// Usage 在普通会话里总在（没有用量时为 null）；一次性会话不带这个键
	Usage any `json:"usage,omitempty"`
}

// activeTurn 是等待引擎 turn/stopped 的一轮。
type activeTurn struct {
	handoff         *expertHandoff // Applied only after this exact turn completes normally.
	skillOwner      Client         // 只允许本轮直接输入的本机页面管理技能；不向后来打开会话的观察者借权。
	adaptiveRun     string
	unattended      bool
	schedulePreview string
	// 仅来自引擎终态事件或已确认的停止，不由宿主推测。写入先于 done 关闭。
	receipt  string
	slot     *ScheduledSlot
	done     chan struct{}
	response *PromptResponse
	err      error
	once     sync.Once
}

func newTurn() *activeTurn { return &activeTurn{done: make(chan struct{})} }

func (t *activeTurn) resolve(response *PromptResponse) {
	t.once.Do(func() {
		t.response = response
		close(t.done)
	})
}

func (t *activeTurn) reject(err error) {
	t.once.Do(func() {
		t.err = err
		close(t.done)
	})
}

// submission 是正在提交的一条输入。
type submission struct {
	skillOwner        Client
	adaptiveRun       string
	unattended        bool
	onScheduleMessage func(string)
	turn              *activeTurn
	slot              *ScheduledSlot
	id                string
	messageID         string
	quote             *store.MessageQuote
	quotes            []*store.MessageQuote
	preparationID     string
	executionID       string
	done              chan struct{}
	ctx               context.Context
	abort             context.CancelCauseFunc
	submitted         bool
	preparing         bool
	// stage 是客户端当前正在做的准备步骤；空表示这段准备结束。交出去之后不再留着。
	stage     string
	automatic bool
	steer     bool
}

type preparationOutcome struct {
	id, executionID string
	unknown         bool
}

func (s *submission) aborted() bool { return s.ctx.Err() != nil }

// queueEdit 是客户端对队列条目的编辑占位。
type queueEdit struct {
	owner     Client
	editID    string
	saving    bool
	cancelled bool
}

// activation 是进行中的激活；并发调用共享同一次。
type activation struct {
	done   chan struct{}
	result *engine.Session
	err    error
}

// LiveSession 是内存中的会话。
type LiveSession struct {
	stored *store.SessionInfo
	phase  Phase
	// capabilitySupportsImages：引擎实例实际采用的模型能否看图
	capabilitySupportsImages *bool
	streamed                 string
	// errorReason 是本轮已经作为 ErrorPart 发进转录的错误；turn/stopped 常用同一个字符串再报一次，据此判重
	errorReason      string
	lastEvent        *store.RecordedEvent
	lastUpdateSeq    int64
	lastUpdateIndex  int
	hasLastUpdate    bool
	modelConfigStale bool
	// configuring 串行化会话配置与新输入
	expertSwitching bool
	handoff         *expertHandoff // Reserves the idle boundary until the handoff is acknowledged.
	configuring     sync.Mutex
	scheduled       bool // 配置锁保护；后台执行期间不接受交互式配置变更。
	compaction      *compactionOutcome
	activating      *activation
	turn            *activeTurn
	// turnGeneration 也记录自主轮次，防止旧请求的停止确认收掉后来开始的新轮次。
	turnGeneration uint64
	// 本轮第一条插话的提交序号；新轮次和重开会话不继承旧的认领范围。
	firstSteerOrder int64
	submission      *submission
	lastPreparation *preparationOutcome
	// lateSteer：用户点了插入本轮但引擎已收尾的那条队列消息
	lateSteer string
	// queueHeld：自动暂停（取消、出错、待确认）没能落盘时在内存里记着暂停，直到用户点继续；不然磁盘一恢复队列就接着发
	queueHeld        bool
	cancelling       chan struct{}
	queueEdits       map[string]*queueEdit
	announcedUserID  string
	deliveryOwners   map[string]Client
	deliveryReceipts map[string]Client
	workspaceError   string
	// 资源协调器维护的字段（SessionResources）
	resourceExpert    *CompiledExpert
	connectors        []map[string]any
	connectorIssues   []map[string]any
	hasConnectors     bool
	connectorError    string
	resourceSignature string
	// serverKeys 保存已接受配置的服务名及模型命名空间 → 服务键；Revision 用于核对发现快照的归属
	serverKeys         map[string]string
	serverKeysRevision int64
	// toolNameIssues 是引擎已接受的配置里因名字不被模型接受而没下发的连接器工具，给界面提示
	toolNameIssues        []map[string]any
	resourceSnapshot      *engine.ResourceSnapshot
	resourceError         string
	skillPreparationError string
	removedSkills         map[string]any
	resourceTask          chan struct{}
	resourcePending       *engine.ResourceConfig
	resourcePendingStamp  *pendingStamp
	resourceAttempt       int64
	resourceWanted        bool
	resourceInstance      int64
}

type compactionOutcome struct {
	skipped     bool
	tokensSaved *int64
}

func boolPtr(value bool) *bool { return &value }

func newLiveSession(stored *store.SessionInfo, phase Phase) *LiveSession {
	return &LiveSession{stored: stored, phase: phase}
}

// isActive 判断引擎里是否有活动实例。
func isActive(s *LiveSession) bool { return s.phase == PhaseReady || s.phase == PhaseRunning }

func strictPhases() bool {
	if override, ok := os.LookupEnv("MONKEYAI_STRICT_PHASES"); ok {
		return override == "1"
	}
	return false
}

// setPhase 是阶段转换的唯一入口；非法转换只记一条日志并按目标阶段继续。
func setPhase(s *LiveSession, next Phase, log func(string)) {
	if s.phase == next {
		return
	}
	legal := false
	for _, allowed := range transitions[s.phase] {
		if allowed == next {
			legal = true
		}
	}
	if !legal {
		message := "session " + s.stored.ID + ": illegal phase transition " + string(s.phase) + " -> " + string(next)
		if strictPhases() {
			panic(message)
		}
		log(message)
	}
	s.phase = next
}
