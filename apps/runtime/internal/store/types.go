// [INPUT]: 依赖单段/多段消息引用快照、引擎共享类型、JSON、时间校验与 Unicode 兼容转换。
// [OUTPUT]: 提供可选交付轮次与历史交付列表；提供会话元信息、含命令和子代理运行标记及当前专家的列表摘要、专家切换恢复意图、资源偏好、事件元信息校验及克隆规范化类型；工具记录保留代码模式的父调用 id，任务保存用户手动停止的确认时间；检查点重建移除任务停止回执产生的思考消息；压缩记录保留展示状态、触发阈值和目标达成情况。 持久保存完整目标快照与会话目标能力。 检查点重建 Goal 输入并排除内部续跑指令。 错误记录独立保存原始报错；检查点升级从事件补回旧历史详情。 GoalSummary 从持久目标提取状态、当前标记和版本；检查点升级补回非阻塞历史兼容提醒。
// [POS]: 持久保存完整会话的任务名称映射，与历史分页无关；store 的持久化数据形状，与共享会话协议对应；检查点升级补回助手附件；事件的 native 标记只供内存中的兼容投影使用。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/json"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/wtf8"
)

// 与 packages/protocol/src/sessions.ts 对应的存储类型。可省略的键用指针或 omitempty 表达"没有这个键"，
// 必须存在的键（如 files、thinking）不加 omitempty。

// ReplayVersion 是 replay.jsonl 的格式版本；与 TS 内核一致，换内核期间冻结。
const ReplayVersion = 11

// 版本 13 从原始事件为旧回答补回整轮搜索来源，历史分页不再依赖工具是否在当前页。
const SchemaVersion = 13

// ToolFilter 与引擎的同形；MarshalJSON 区分"没有这个键"与空数组。
type ToolFilter = engine.ToolFilter

type ResourcePreferences struct {
	MissingExpertKnowledge bool                       `json:"missing_expert_knowledge,omitempty"`
	RequiredKnowledgeIDs   []string                   `json:"required_knowledge_base_ids,omitempty"`
	UserKnowledgeIDs       []string                   `json:"user_knowledge_base_ids,omitempty"`
	KnowledgeBaseIDs       []string                   `json:"knowledge_base_ids,omitempty"`
	Enabled                map[string]bool            `json:"enabled"`
	ToolStates             map[string]map[string]bool `json:"tool_states"`
	BuiltinTools           ToolFilter                 `json:"builtin_tools"`
	ConnectorBindings      map[string]string          `json:"connector_bindings"`
}

// Thinking 是模型的思考设置，与引擎的同形。
type Thinking = engine.Thinking

type Context struct {
	Used   int64 `json:"used"`
	Window int64 `json:"window"`
}

type PlanItem struct {
	Content  string `json:"content"`
	Status   string `json:"status"`
	Priority string `json:"priority"`
}

type FileChange struct {
	Path       string `json:"path"`
	Operation  string `json:"operation"`
	ToolCallID string `json:"toolCallId"`
	MessageID  string `json:"messageId"`
}

type Parent struct {
	SessionID  string `json:"sessionId"`
	ToolCallID string `json:"toolCallId"`
}

type Agent struct {
	Type        string `json:"type,omitempty"`
	Name        string `json:"name,omitempty"`
	Description string `json:"description,omitempty"`
}

type Task struct {
	ID             string  `json:"id"`
	Type           string  `json:"type"`
	Status         string  `json:"status"`
	Ready          *bool   `json:"ready,omitempty"`
	Subject        string  `json:"subject"`
	Command        string  `json:"command,omitempty"`
	AgentID        string  `json:"agentId,omitempty"`
	AgentType      string  `json:"agentType,omitempty"`
	SessionID      string  `json:"sessionId,omitempty"`
	Background     bool    `json:"background"`
	ToolCallID     string  `json:"toolCallId"`
	LastToolCallID string  `json:"lastToolCallId,omitempty"`
	StartedAt      int64   `json:"startedAt"`
	FinishedAt     *int64  `json:"finishedAt,omitempty"`
	UserStops      []int64 `json:"userStops,omitempty"`
	ExitCode       *int64  `json:"exitCode,omitempty"`
}

// Relocation 是一次搬家前的工作目录：From 在事件序号 (After, Until] 期间是会话的工作目录。
// Until 为空表示正在为这次搬家重放，区间延伸到事件日志末尾。
type Relocation struct {
	From  string `json:"from"`
	After int64  `json:"after"`
	Until *int64 `json:"until,omitempty"`
}

// ExpertSwitchIntent 在调用引擎前持久保存，不把未知结果当作失败重放。
type ExpertSwitchIntent struct {
	PreviousID             string                    `json:"previousId"`
	TargetID               string                    `json:"targetId"`
	ReturnExpertID         *string                   `json:"returnExpertId,omitempty"`
	TaskConnectorOverrides map[string]bool           `json:"taskConnectorOverrides,omitempty"`
	ResourceRevision       int64                     `json:"resourceRevision"`
	ResourceIDs            []string                  `json:"resourceIds"`
	Capabilities           map[string]map[string]any `json:"capabilities"`
	Preferences            ResourcePreferences       `json:"preferences"`
}

// ModelSwitch 记录切换当时的展示名，不依赖之后的模型目录，也不写入引擎对话。
type ModelSwitch struct {
	At   int64  `json:"at"`
	From string `json:"from"`
	To   string `json:"to"`
}

// SessionInfo 是会话 meta 里的会话身份、选项与派生状态。
type SessionInfo struct {
	ScheduledSession            bool                 `json:"scheduledSession,omitempty"`
	Goal                        json.RawMessage      `json:"goal"`
	GoalModeAvailable           bool                 `json:"goalModeAvailable"`
	ID                          string               `json:"id"`
	ProjectID                   string               `json:"projectId,omitempty"`
	ChatWorktree                bool                 `json:"chatWorktree,omitempty"`
	Cwd                         string               `json:"cwd"`
	IsDefaultWorkspace          *bool                `json:"isDefaultWorkspace,omitempty"`
	Title                       *string              `json:"title,omitempty"`
	TitleSource                 string               `json:"titleSource,omitempty"`
	Pinned                      bool                 `json:"pinned,omitempty"`
	ArchivedAt                  string               `json:"archivedAt,omitempty"`
	Model                       string               `json:"model,omitempty"`
	ModelSwitches               []ModelSwitch        `json:"modelSwitches,omitempty"`
	Thinking                    *Thinking            `json:"thinking"`
	PendingExpertSwitch         *ExpertSwitchIntent  `json:"pendingExpertSwitch,omitempty"`
	ExpertID                    string               `json:"expertId,omitempty"`
	ReturnExpertID              *string              `json:"returnExpertId,omitempty"`         // 临时调用前的专家；空字符串表示通用助手。
	TaskConnectorOverrides      map[string]bool      `json:"taskConnectorOverrides,omitempty"` // 仅含临时从关变开的键；值表示原来是否显式关闭。
	ResourceRevision            *int64               `json:"resourceRevision,omitempty"`
	ResourceIDs                 *[]string            `json:"resourceIds,omitempty"`
	ResourcePreferences         *ResourcePreferences `json:"resourcePreferences,omitempty"`
	ResourcePreferencesRevision *int64               `json:"resourcePreferencesRevision,omitempty"`
	SkillSelectionVersion       *int64               `json:"skillSelectionVersion,omitempty"`
	SkillSelectionNeedsReview   *bool                `json:"skillSelectionNeedsReview,omitempty"`
	Mode                        string               `json:"mode"`
	ConfigurationRevision       uint64               `json:"configurationRevision,omitempty"`
	Status                      string               `json:"status"`
	ExecutionID                 string               `json:"executionId,omitempty"`
	CreatedAt                   string               `json:"createdAt"`
	UpdatedAt                   string               `json:"updatedAt"`
	// ReadAt 是最近一次有客户端看过这个会话最新一轮的时刻；只前进不后退，且不参与活动时间。
	// 它由客户端显式上报，runtime 只当事实保存，不据此推断谁读过。
	ReadAt                string                     `json:"readAt,omitempty"`
	Context               *Context                   `json:"context,omitempty"`
	LastError             string                     `json:"lastError,omitempty"`
	LastErrorInTranscript *bool                      `json:"lastErrorInTranscript,omitempty"`
	Plan                  *[]PlanItem                `json:"plan,omitempty"`
	Files                 []FileChange               `json:"files"`
	Parent                *Parent                    `json:"parent,omitempty"`
	Agent                 *Agent                     `json:"agent,omitempty"`
	Tasks                 *[]Task                    `json:"tasks,omitempty"`
	TaskSubjects          map[string]string          `json:"taskSubjects,omitempty"`
	Capabilities          *map[string]map[string]any `json:"capabilities,omitempty"`
	// Relocations 是数据目录搬家前普通对话用过的工作目录，按时间先后；每条只管它作为工作目录期间的事件
	Relocations []Relocation `json:"relocations,omitempty"`
	// MediaImageModelID / MediaVideoModelID 是本会话选用的生图、生视频模型；空表示按目录第一个回落。
	MediaImageModelID string `json:"mediaImageModelId,omitempty"`
	MediaVideoModelID string `json:"mediaVideoModelId,omitempty"`
	// Design 是旧版本设计会话的字段，读取时迁成 capabilities.design
	Design map[string]any `json:"design,omitempty"`
	// 首条输入的有界预览随元数据持久化，侧栏不需要订阅消息。
	Card *CardPreview `json:"card,omitempty"`
}

// Clone 深拷贝（JSON 往返），与 infoFrom 的拷贝语义一致。
func (info *SessionInfo) Clone() *SessionInfo {
	data, _ := json.Marshal(info)
	var out SessionInfo
	_ = json.Unmarshal(data, &out)
	out.normalize()
	return &out
}

// normalize 与 infoFrom 一致：files 总在、thinking 总在、旧字段迁移、不留 false/null 的可选键。
func (info *SessionInfo) normalize() {
	if info.Files == nil {
		info.Files = []FileChange{}
	}
	if info.ResourcePreferences != nil {
		info.ResourcePreferences.BuiltinTools = migrateToolFilter(info.ResourcePreferences.BuiltinTools)
	}
	if info.Capabilities == nil && info.Design != nil {
		capabilities := map[string]map[string]any{"design": info.Design}
		info.Capabilities = &capabilities
	}
	info.Design = nil
}

var infrastructureTools = map[string]bool{"CapabilitySearch": true, "ToolSearch": true, "ToolLoad": true, "SkillSearch": true, "SkillLoad": true, "Skill": true, "Workflow": true, "StructuredOutput": true}

// migrateToolFilter 与 protocol 的 migrateToolFilter 一致：旧的持久化过滤器里可能含有后来成为基础设施的工具。
func migrateToolFilter(filter ToolFilter) ToolFilter {
	touched := false
	for _, name := range filter.Whitelist {
		if infrastructureTools[name] {
			touched = true
		}
	}
	for _, name := range filter.Blacklist {
		if infrastructureTools[name] {
			touched = true
		}
	}
	if !touched {
		return filter
	}
	out := filter
	if filter.Whitelist != nil {
		kept := make([]string, 0, len(filter.Whitelist))
		for _, name := range filter.Whitelist {
			if !infrastructureTools[name] {
				kept = append(kept, name)
			}
		}
		// 空白名单表示不限制：只剩发现类工具的旧白名单保持限制，直到用户选了可执行的工具
		if len(kept) > 0 {
			out.Whitelist = kept
		}
	}
	if filter.Blacklist != nil {
		kept := make([]string, 0, len(filter.Blacklist))
		for _, name := range filter.Blacklist {
			if !infrastructureTools[name] {
				kept = append(kept, name)
			}
		}
		out.Blacklist = kept
	}
	return out
}

// Part 是消息里的一段：text / thought / tool_call / file / compaction / error / history_notice / canvas_node。
type Part struct {
	FileSelection     *SourceSelection   `json:"fileSelection,omitempty"`
	OriginalSHA256    string             `json:"originalSha256,omitempty"`
	BrowserAnnotation *BrowserAnnotation `json:"browserAnnotation,omitempty"`
	Type              string             `json:"type"`
	Text              *string            `json:"text,omitempty"`
	ToolCallID        string             `json:"toolCallId,omitempty"`
	Name              string             `json:"name,omitempty"`
	URI               string             `json:"uri,omitempty"`
	CanvasNodeID      string             `json:"canvasNodeId,omitempty"`
	Kind              string             `json:"kind,omitempty"`
	Status            string             `json:"status,omitempty"`
	TokensSaved       *int64             `json:"tokensSaved,omitempty"`
	BeforeTokens      *int64             `json:"beforeTokens,omitempty"`
	AfterTokens       *int64             `json:"afterTokens,omitempty"`
	TriggerTokens     *int64             `json:"triggerTokens,omitempty"`
	TargetTokens      *int64             `json:"targetTokens,omitempty"`
	TargetReached     *bool              `json:"targetReached,omitempty"`
	Reason            string             `json:"reason,omitempty"`
	RawError          string             `json:"rawError,omitempty"`
	ID                string             `json:"id,omitempty"`
	Title             string             `json:"title,omitempty"`
	NodeType          string             `json:"nodeType,omitempty"`
}

func textPart(kind, text string) Part { return Part{Type: kind, Text: &text} }

type NotificationTask struct {
	Type    string `json:"type"`
	Subject string `json:"subject"`
	Status  string `json:"status"`
}

// Origin 是消息的来源：notification（后台任务唤醒的续跑）或 steer（轮次中插入的输入）。
type Origin struct {
	Type      string             `json:"type"`
	Tasks     []NotificationTask `json:"tasks,omitempty"`
	State     string             `json:"state,omitempty"`
	AppliedAt *int64             `json:"appliedAt,omitempty"`
}

type Message struct {
	ExecutionID    string          `json:"executionId,omitempty"`
	ForkBlocked    bool            `json:"forkBlocked,omitempty"`
	Forkable       bool            `json:"forkable,omitempty"`
	SearchSources  []SearchSource  `json:"searchSources,omitempty"` // 仅轮末助手消息持有，可独立分页。
	DeferredSteps  int             `json:"deferredSteps,omitempty"` // 仅在出站阅读页设置，不写入 replay。
	TurnID         string          `json:"turnId,omitempty"`
	Quote          *MessageQuote   `json:"quote,omitempty"`
	Quotes         []*MessageQuote `json:"quotes,omitempty"`
	ID             string          `json:"id"`
	QueueMessageID string          `json:"queueMessageId,omitempty"`
	Role           string          `json:"role"`
	At             int64           `json:"at"`
	// StartedAt / EndedAt 只记在助手消息上：建立到停止接收内容的区间，界面据此显示一轮用时。
	// At 跟着最后一段内容走，所以起点要单独记；旧记录没有这两个键就不显示用时。
	StartedAt int64        `json:"startedAt,omitempty"`
	EndedAt   *int64       `json:"endedAt,omitempty"`
	Parts     []Part       `json:"parts"`
	Files     []FileChange `json:"files,omitempty"`
	Origin    *Origin      `json:"origin,omitempty"`
}

type ToolCall struct {
	SearchSources   []SearchSource       `json:"searchSources,omitempty"`   // 出站预览，不随摘要或工具输出截断。
	ScheduleList    *ScheduleListSummary `json:"scheduleList,omitempty"`    // 阅读页只带前两项及总数。
	ScheduleEmpty   bool                 `json:"scheduleEmpty,omitempty"`   // 查询确实返回空列表，仅用于出站阅读页。
	SchedulePreview string               `json:"schedulePreview,omitempty"` // 仅用于出站阅读页。
	DeferredDetail  bool                 `json:"deferredDetail,omitempty"`
	ID              string               `json:"id"`
	Name            string               `json:"name"`
	// ParentToolCallID 指向代码模式里发起这次内层调用的 ExecuteCode；普通工具调用为空。
	ParentToolCallID string          `json:"parentToolCallId,omitempty"`
	Title            string          `json:"title"`
	Kind             string          `json:"kind"`
	Status           string          `json:"status"`
	Input            json.RawMessage `json:"input,omitempty"`
	Output           *string         `json:"output,omitempty"`
	OutputTruncated  *bool           `json:"outputTruncated,omitempty"`
	OutputLength     *int64          `json:"outputLength,omitempty"`
	IsError          *bool           `json:"isError,omitempty"`
	StartedAt        int64           `json:"startedAt"`
	EndedAt          *int64          `json:"endedAt,omitempty"`
	Summary          string          `json:"summary,omitempty"`
}

// ReplayRecord 是 replay.jsonl 的一行：一条完整消息及其工具数据，带来源事件区间。
type ReplayRecord struct {
	ForkStopKnown bool                 `json:"forkStopKnown,omitempty"`
	TurnStatus    string               `json:"turnStatus,omitempty"` // 仅轮首用户消息保存收尾时的状态；旧回放可能没有。
	Version       int                  `json:"version"`
	FromSeq       int64                `json:"from_seq"`
	ToSeq         int64                `json:"to_seq"`
	Message       *Message             `json:"message"`
	ToolCalls     map[string]*ToolCall `json:"toolCalls"`
}

// RPCError 是引擎消息里的错误对象。
type RPCError struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
}

// EngineMessage 是引擎实际收发的 JSON-RPC 消息的解析视图；原文另存，这里只取投影要看的字段。
type EngineMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  map[string]any  `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *RPCError       `json:"error,omitempty"`
}

// Event 是 events.jsonl 的一行：日志信封加引擎原始消息。
type Event struct {
	HandoffInput   *HandoffInput   `json:"handoffInput,omitempty"`
	InputSnapshot  *InputSnapshot  `json:"inputSnapshot,omitempty"`
	Version        int             `json:"version"`
	Seq            int64           `json:"seq"`
	At             string          `json:"at"`
	Direction      string          `json:"direction"`
	Message        json.RawMessage `json:"message"`
	RequestMethod  string          `json:"requestMethod,omitempty"`
	QueueMessageID string          `json:"queueMessageId,omitempty"`
	// native 由历史解码设置，不落盘；区分旧原生输入与当前格式的请求回声。
	native bool
}

// parsed 解析消息视图；解析失败时返回空视图。
func (e *Event) parsed() *EngineMessage {
	var message EngineMessage
	if err := json.Unmarshal(wtf8.Sanitize(e.Message), &message); err != nil {
		return &EngineMessage{}
	}
	return &message
}

// method 是请求或通知的方法名；应答用 requestMethod 关联。
func (e *Event) method(m *EngineMessage) string {
	if m.Method != "" {
		return m.Method
	}
	return e.RequestMethod
}

// validatedMethod 校验日志版本、时间和 RPC 方法名；摘要与重放共用，读取元信息不展开正文。
func (e *Event) validatedMethod() (string, bool) {
	var header struct {
		JSONRPC string `json:"jsonrpc"`
		Method  string `json:"method"`
	}
	if err := json.Unmarshal(e.Message, &header); err != nil {
		return "", false
	}
	method := e.method(&EngineMessage{Method: header.Method})
	_, timeErr := time.Parse(time.RFC3339Nano, e.At)
	return method, e.Version == 1 && timeErr == nil && header.JSONRPC == "2.0" && method != ""
}

// HistoryPage 是 _monkeyai/session/messages 的一页。
type HistoryPage struct {
	ReadingPage bool                 `json:"readingPage,omitempty"`
	Deliveries  []Delivery           `json:"deliveries,omitempty"`
	Session     *SessionInfo         `json:"session"`
	Messages    []*Message           `json:"messages"`
	ToolCalls   map[string]*ToolCall `json:"toolCalls"`
	OlderCursor *string              `json:"olderCursor"`
	NewerCursor *string              `json:"newerCursor"`
	EventSeq    int64                `json:"eventSeq"`
}

type OutlineEntry struct {
	ID          string  `json:"id"`
	At          int64   `json:"at"`
	Text        string  `json:"text"`
	Attachments int     `json:"attachments"`
	Cursor      *string `json:"cursor"`
}

type Outline struct {
	EventSeq int64          `json:"eventSeq"`
	Entries  []OutlineEntry `json:"entries"`
}

// GoalSummary 只供通知判定，不携带目标正文或验收证据。
type GoalSummary struct {
	Status       string `json:"status"`
	IsCurrent    bool   `json:"is_current"`
	StateVersion uint64 `json:"state_version"`
}

func (s *SessionInfo) GoalSummary() *GoalSummary {
	var summary GoalSummary
	if json.Unmarshal(s.Goal, &summary) != nil || summary.Status == "" {
		return nil
	}
	return &summary
}

// CardPreview 是侧栏卡片需要的首条用户输入，只含短正文和附件名。
type CardPreview struct {
	Text        string   `json:"text,omitempty"`
	Attachments []string `json:"attachments,omitempty"`
}

// Summary 是会话列表里的一条。
type Summary struct {
	ExpertID              string
	ConfigurationRevision uint64
	ID                    string
	ProjectID             string
	Cwd                   string
	IsDefaultWorkspace    *bool
	Title                 *string
	TitleSource           string
	Status                string
	AgentsRunning         bool
	ProcessesRunning      bool
	GoalSummary           *GoalSummary
	CreatedAt             string
	UpdatedAt             string
	ReadAt                string
	Pinned                bool
	ArchivedAt            string
	Parent                *Parent
	Agent                 *Agent
	Capabilities          *map[string]map[string]any
	Card                  *CardPreview
}

// IsInfrastructureTool 判断是不是引擎的基础设施工具（不能出现在内置工具过滤里）。
func IsInfrastructureTool(name string) bool { return infrastructureTools[name] }
