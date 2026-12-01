/**
 * [INPUT]: 依赖引擎 JSON-RPC 数据契约。
 * [OUTPUT]: 提供会话摘要生成开关、模型与 MCP 的直连地址、显式 TLS 开关、客户端身份、输出语言与本地化专家展示信息、资源、轮次与事件类型。 模型可覆盖思考强度列表，协议控制模式由引擎解析。包含目标快照、能力协商与目标变更回调。
 * [POS]: 引擎适配层的共享数据边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// Package engine 是运行时对内驱动引擎的接口与 OhMyAgent（--stdio）适配器。
// 原始 JSON-RPC 经 Message 回调交给日志；语义事件供运行时在客户端出口适配 ACP。
package engine

import "encoding/json"

// Exchange 是一条与引擎实际收发的消息；Message 保留原文。
type Exchange struct {
	SessionID     string
	Direction     string
	Message       json.RawMessage
	RequestMethod string
}

// Info 是引擎启动时报出的身份与能力。
type Info struct {
	Name            string   `json:"name"`
	Version         string   `json:"version"`
	ProtocolVersion string   `json:"protocolVersion"`
	Capabilities    []string `json:"capabilities"`
}

// Has 判断引擎是否声明了某项能力。
func (i *Info) Has(capability string) bool {
	if i == nil {
		return false
	}
	for _, item := range i.Capabilities {
		if item == capability {
			return true
		}
	}
	return false
}

// Thinking 是模型的思考设置。
type Thinking struct {
	Enabled bool   `json:"enabled"`
	Effort  string `json:"effort,omitempty"`
}

// ModelConfig 是内联给引擎的模型配置（ohmyagent 的 RuntimeModelConfig）。
type ModelConfig struct {
	Name                  string            `json:"name"`
	Type                  string            `json:"type"`
	Model                 string            `json:"model,omitempty"`
	BaseURL               string            `json:"base_url,omitempty"`
	TLSInsecureSkipVerify bool              `json:"tls_insecure_skip_verify,omitempty"`
	Headers               map[string]string `json:"headers,omitempty"`
	APIKey                string            `json:"api_key,omitempty"`
	ContextWindow         int64             `json:"context_window,omitempty"`
	MaxOutput             int64             `json:"max_output,omitempty"`
	SupportsImages        *bool             `json:"supports_images,omitempty"`
	Thinking              *Thinking         `json:"thinking,omitempty"`
	ThinkingEfforts       *[]string         `json:"thinking_efforts,omitempty"`
}

// ToolFilter 是内置或 MCP 工具的白名单与黑名单。
type ToolFilter struct {
	Whitelist []string `json:"whitelist,omitempty"`
	Blacklist []string `json:"blacklist,omitempty"`
}

// MarshalJSON 区分"没有这个键"与空数组。
func (f ToolFilter) MarshalJSON() ([]byte, error) {
	out := map[string]any{}
	if f.Whitelist != nil {
		out["whitelist"] = f.Whitelist
	}
	if f.Blacklist != nil {
		out["blacklist"] = f.Blacklist
	}
	return json.Marshal(out)
}

// MCPServer 是 resource_config 里的一台 MCP 服务。
type MCPServer struct {
	// Name 是稳定的服务与权限标识；ToolNamespace 可独立指定模型看到的前缀。
	Name          string   `json:"name"`
	ToolNamespace string   `json:"tool_namespace,omitempty"`
	DisplayName   string   `json:"display_name,omitempty"`
	Description   string   `json:"description,omitempty"`
	Transport     string   `json:"transport"`
	Command       string   `json:"command,omitempty"`
	Args          []string `json:"args,omitempty"`
	URL           string   `json:"url,omitempty"`
	// 每台服务独立配置，false 时省略。
	TLSInsecureSkipVerify bool              `json:"tls_insecure_skip_verify,omitempty"`
	Env                   map[string]string `json:"env,omitempty"`
	Headers               map[string]string `json:"headers,omitempty"`
	Connector             *MCPConnector     `json:"connector,omitempty"`
	ToolFilter            *ToolFilter       `json:"tool_filter,omitempty"`
	Enabled               *bool             `json:"enabled,omitempty"`
	ToolStates            map[string]bool   `json:"tool_states"`
	// PreferenceKey 是资源选择里的服务键（本机与宿主能力是名字，服务端连接器是 server/<id>），不发给引擎
	PreferenceKey string `json:"-"`
	// DroppedTools 是因名字不被会话模型接受而没有下发的连接器工具，只在运行时内部用，不发给引擎
	DroppedTools []string `json:"-"`
	// NameBlocked：连接器本来有可用的工具，却因为名字一个都下发不了；专家必需它时要拦住发送。只在运行时内部用
	NameBlocked bool `json:"-"`
}

type MCPConnector struct {
	ID       string `json:"id,omitempty"`
	Provider string `json:"provider"`
}

// ResourceRef 是引擎读取的一份资源：规则文件、技能包目录或专家包目录。
type ResourceRef struct {
	ID      string `json:"id"`
	Path    string `json:"path"`
	Version string `json:"version"`
	Enabled bool   `json:"enabled"`
}

// ExpertDisplay 是客户端当前展示的专家名称和简介，不改变专家标识与提示词。
type ExpertDisplay struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
}

// ResourceConfig 是会话的完整资源配置。
type ResourceConfig struct {
	ExpertCatalog    *[]ExpertCandidate `json:"expert_catalog,omitempty"`
	SkillCatalog     []SkillCandidate   `json:"skill_catalog,omitempty"`
	Identity         string             `json:"identity,omitempty"`
	ResponseLanguage string             `json:"response_language,omitempty"`
	ExpertDisplay    *ExpertDisplay     `json:"expert_display,omitempty"`
	Revision         int64              `json:"revision"`
	Rules            []ResourceRef      `json:"rules"`
	Skills           []ResourceRef      `json:"skills"`
	Experts          []ResourceRef      `json:"experts"`
	BuiltinTools     ToolFilter         `json:"builtin_tools"`
	MCPConfig        MCPConfig          `json:"mcp_config"`
}

type MCPConfig struct {
	Servers []MCPServer `json:"servers"`
}

// CreateSessionParams 是 session/create 的输入。
type CreateSessionParams struct {
	ForkSource       string
	ForkCursor       int64
	ForkCompleted    int64
	ForkAt           int64
	ForkDigest       string
	GoalMode         bool
	SessionID        string
	Cwd              string
	Model            string
	ModelConfig      *ModelConfig
	ResourceConfig   *ResourceConfig
	PreloadTools     []string
	PermissionMode   string
	ToolUseSummaries *bool
	Resume           string
	ExpertID         string
}

// Session 是 session/create 的结果。
type Session struct {
	Goal              json.RawMessage
	GoalModeAvailable bool
	SessionID         string
	Model             string
	ContextWindow     int64
	Resumed           bool
	ExpertID          string
	Resources         *ResourceSnapshot
}

// ResourceSnapshot 是引擎里会话资源的实际生效状态。
type ResourceSnapshot struct {
	Revision        int64            `json:"revision"`
	StateVersion    int64            `json:"state_version"`
	Items           []ResourceItem   `json:"items"`
	CapabilityIndex *json.RawMessage `json:"capability_index,omitempty"`
}

type ResourceItem struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	Source    string `json:"source,omitempty"`
	ParentID  string `json:"parent_id,omitempty"`
	Version   string `json:"version,omitempty"`
	Digest    string `json:"digest,omitempty"`
	Enabled   bool   `json:"enabled"`
	Available bool   `json:"available"`
	Status    string `json:"status"`
	Reason    string `json:"reason,omitempty"`
}

// TurnStopped 是一轮的结束。
type TurnStopped struct {
	ScheduleVerification *ScheduleVerification
	Goal                 json.RawMessage
	SessionID            string
	StopReason           string
	Error                string
	Usage                *Usage
	SubagentUsage        *Usage
	ContextUsed          *int64
	ContextWindow        *int64
}

// ScheduleVerification 仅由引擎的轮次终态通知携带，不从助手回复解析。
type ScheduleVerification struct {
	Token   string `json:"token"`
	Outcome string `json:"outcome"`
}

const ScheduleVerificationCapability = "scheduleVerificationV1"

func (v *ScheduleVerification) FailureFor(token string) string {
	if v == nil || token == "" || v.Token != token {
		return "schedule_verification_missing"
	}
	switch v.Outcome {
	case "passed":
		return ""
	case "unmet":
		return "schedule_requirements_unmet"
	case "timeout":
		return "schedule_verification_timeout"
	case "evidence_limit":
		return "schedule_verification_limit"
	case "review_service_error", "review_invalid_report", "review_truncated", "review_cancelled":
		return "schedule_" + v.Outcome
	default:
		return "schedule_verification_missing"
	}
}

type Usage struct {
	InputTokens              *int64 `json:"input_tokens"`
	OutputTokens             *int64 `json:"output_tokens"`
	CacheCreationInputTokens *int64 `json:"cache_creation_input_tokens"`
	CacheReadInputTokens     *int64 `json:"cache_read_input_tokens"`
}

// PermissionRequest 是引擎的审批请求。
type PermissionRequest struct {
	RequestID  string
	SessionID  string
	ToolCallID string
	Tool       string
	Input      json.RawMessage
}

// Question 是引擎（AskUserQuestion 工具）向用户提的一道题；原样转给客户端。
type Question = json.RawMessage

// QuestionRequest 是引擎的提问。
type QuestionRequest struct {
	RequestID string
	SessionID string
	Questions []Question
}

// Answer 是用户对一道题的回答。
type Answer = json.RawMessage

// Task 是引擎里一个运行时任务（task/get）。
type Task struct {
	ID          string
	Type        string
	Status      string
	Subject     string
	Description string
	Result      *string
	StartedAt   *int64
	FinishedAt  *int64
	ExitCode    *int64
}

// Event 是 ohmyagent 的 event/stream 载荷。
type Event struct {
	Type              string         `json:"type"`
	SessionID         string         `json:"session_id"`
	TurnID            string         `json:"turn_id,omitempty"`
	ToolCallID        string         `json:"tool_call_id,omitempty"`
	ParentSessionID   string         `json:"parent_session_id,omitempty"`
	ParentToolCallID  string         `json:"parent_tool_call_id,omitempty"`
	ParentDescription string         `json:"parent_description,omitempty"`
	ParentName        string         `json:"parent_name,omitempty"`
	ParentAgentType   string         `json:"parent_agent_type,omitempty"`
	Data              map[string]any `json:"data"`
	Timestamp         *float64       `json:"timestamp,omitempty"`
	Seq               *float64       `json:"seq,omitempty"`
}

// RequestCancelled 是引擎撤回的审批或提问。
type RequestCancelled struct {
	RequestID string
	SessionID string
	Reason    string
}

// Handlers 是运行时登记的引擎事件回调；Message 必须在语义事件和请求发送之前发出，供持久化原始消息。
type Handlers struct {
	ResourcesChanged []func(sessionID string, snapshot *ResourceSnapshot)
	Message          []func(exchange Exchange)
	Event            []func(event *Event)
	Permission       []func(request *PermissionRequest)
	Question         []func(request *QuestionRequest)
	Delivery         []func(request *DeliveryRequest)
	PrepareSkill     []func(request SkillPrepareRequest)
	RequestCancelled []func(info RequestCancelled)
	GoalChanged      []func(sessionID string, goal json.RawMessage)
	TurnStarted      []func(sessionID, source string)
	TurnStopped      []func(info *TurnStopped)
	Dropped          []func(count int)
	Exit             []func(code int)
	Log              []func(line string)
}
