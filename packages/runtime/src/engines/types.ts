// 引擎接口：运行时对外讲 ACP，对内通过这个接口驱动具体引擎。第一个引擎是 ohmyagent。
// 原始 JSON-RPC 经 message 事件交给日志；语义事件供 runtime 在客户端出口适配 ACP。
import type { ConnectorProviderRef, EngineMessage, ModelThinking, ResourceSnapshot, SkillCommand, ToolFilter } from '@monkeyai/protocol'

export interface EngineExchange {
  sessionId: string
  direction: 'in' | 'out'
  message: EngineMessage
  requestMethod?: string
}

export type PermissionMode = 'default' | 'plan' | 'auto' | 'bypassPermissions'

export interface EngineInfo {
  name: string
  version: string
  protocolVersion: string
  capabilities: string[]
}

export interface EngineSession {
  sessionId: string
  model: string
  contextWindow?: number
  resumed?: boolean
  expertId?: string
  resources?: ResourceSnapshot
}

/** 内联给引擎的模型配置（ohmyagent 的 RuntimeModelConfig）：资源 ID + 协议 + 端点 + 凭证 + 能力 */
export interface EngineModelConfig {
  name: string
  type: 'anthropic' | 'openai-chat' | 'openai-responses'
  model?: string
  base_url?: string
  api_key?: string
  headers?: Record<string, string>
  signing_secret?: string
  context_window?: number
  max_output?: number
  supports_images?: boolean
  thinking?: { enabled: boolean; effort?: string }
  [key: string]: unknown
}

export interface EngineMcpServer {
  name: string
  transport: 'stdio' | 'streamable-http'
  command?: string
  args?: string[]
  url?: string
  env?: Record<string, string>
  headers?: Record<string, string>
  connector?: { id?: string; provider: string }
  tool_filter?: ToolFilter
  enabled?: boolean
  tool_states?: Record<string, boolean>
}

export interface EngineResourceRef {
  id: string
  path: string
  version: string
  enabled: boolean
}

export interface EngineResourceConfig {
  revision: number
  rules: EngineResourceRef[]
  skills: EngineResourceRef[]
  experts: EngineResourceRef[]
  builtin_tools: ToolFilter
  mcp_config: { servers: EngineMcpServer[] }
}

export interface EngineExpertCard {
  id: string
  name: string
  description: string
  category?: string
  tags?: string[]
  skills?: { path: string }[]
  builtin_tools: ToolFilter
  connector_providers?: ConnectorProviderRef[]
  source: string
}

export interface EngineCreateSessionParams {
  /** 由 session/generate_id 预生成；用于在创建前绑定会话级资源。 */
  sessionId?: string
  cwd: string
  /** 模型资源 ID，供引擎选择内联配置；请求上游的值在 modelConfig.model */
  model?: string
  /** 内联模型配置；给了就不查引擎自己的 settings.json */
  modelConfig?: EngineModelConfig
  resourceConfig: EngineResourceConfig
  /** Exact MCP tool names to expose in the first request; loading does not execute them. */
  preloadTools?: string[]
  permissionMode?: PermissionMode
  resume?: string
  /** ID must belong to resourceConfig.experts. */
  expertId?: string
}

export interface EngineTurnStopped {
  sessionId: string
  stopReason: 'complete' | 'interrupted' | 'error' | 'max_turns' | 'output_limit'
  error?: string
  usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number }
  contextUsed?: number
  contextWindow?: number
}

export interface EnginePermissionRequest {
  requestId: string
  sessionId: string
  toolCallId?: string
  tool: string
  input: unknown
}

export interface EngineQuestionOption {
  label: string
  description?: string
}

/** 引擎（AskUserQuestion 工具）向用户提的一道题 */
export interface EngineQuestion {
  question: string
  header: string
  options: EngineQuestionOption[]
  multiSelect: boolean
}

/** 用户对一道题的回答；custom 表示 selected 里是自由输入而不是选项 */
export interface EngineAnswer {
  header: string
  question: string
  selected: string[]
  custom?: boolean
}

/** 引擎里一个运行时任务（task/get）：进程带实时输出，子代理带结果 */
export interface EngineTask {
  id: string
  type: 'process' | 'agent'
  status: string
  subject?: string
  description?: string
  result?: string
  startedAt?: number
  finishedAt?: number
  exitCode?: number
}

export interface EngineQuestionRequest {
  requestId: string
  sessionId: string
  questions: EngineQuestion[]
}

/** ohmyagent 的 event/stream 载荷；其他引擎按此形状归一化 */
export interface EngineEvent {
  type: string
  session_id: string
  turn_id?: string
  tool_call_id?: string
  parent_session_id?: string
  parent_tool_call_id?: string
  parent_description?: string
  data: Record<string, unknown> | null
  timestamp?: number
  seq?: number
}

export interface EngineEvents {
  resourcesChanged: (sessionId: string, snapshot: ResourceSnapshot) => void
  /** 必须在语义事件和请求发送之前发出，供持久化原始消息。 */
  message: (exchange: EngineExchange) => void
  event: (event: EngineEvent) => void
  permission: (req: EnginePermissionRequest) => void
  question: (req: EngineQuestionRequest) => void
  requestCancelled: (info: { requestId: string; sessionId: string; reason: string }) => void
  turnStarted: (info: { sessionId: string; source: string }) => void
  turnStopped: (info: EngineTurnStopped) => void
  dropped: (count: number) => void
  exit: (code: number | null) => void
  log: (line: string) => void
}

export interface Engine {
  readonly info: EngineInfo | null
  start(): Promise<EngineInfo>
  stop(): Promise<void>
  prepareSession?(): Promise<{ sessionId: string }>
  createSession(params: EngineCreateSessionParams): Promise<EngineSession>
  updateResources(sessionId: string, config: EngineResourceConfig): Promise<void>
  listResources(sessionId: string): Promise<ResourceSnapshot>
  sendMessage(sessionId: string, message: string): Promise<void>
  steer(sessionId: string, message: string): Promise<void>
  cancel(sessionId: string): Promise<{ stopped: boolean }>
  destroySession(sessionId: string): Promise<void>
  /** 永久删除引擎自己的会话数据；引擎没有 sessionDelete 能力时返回 false */
  deleteSession(sessionId: string): Promise<boolean>
  switchMode(sessionId: string, mode: PermissionMode): Promise<PermissionMode>
  switchModel(sessionId: string, model: string, modelConfig?: EngineModelConfig): Promise<{ model: string; contextWindow?: number }>
  setThinking(sessionId: string, thinking: ModelThinking): Promise<ModelThinking>
  /** 手动压缩上下文；引擎在会话运行中会拒绝。压缩事件经 event/stream 到达，这里只返回压缩后的用量 */
  compact(sessionId: string): Promise<{ contextUsed?: number; contextWindow?: number }>
  /** 后台任务：进程和子代理都由父会话持有；查询不进会话日志 */
  getTask(sessionId: string, taskId: string): Promise<EngineTask>
  cancelTask(sessionId: string, taskId: string): Promise<{ stopped: boolean }>
  cancelSubagent(sessionId: string, agentId: string): Promise<{ stopped: boolean }>
  listExperts(cwd?: string): Promise<EngineExpertCard[]>
  listSkills(sessionId: string): Promise<SkillCommand[]>
  listSessions(): Promise<{ id: string; cwd?: string; model?: string; lastActive?: number; summary?: string }[]>
  respondPermission(requestId: string, approved: boolean, remember?: boolean): Promise<void>
  respondQuestion(requestId: string, answers: EngineAnswer[], cancelled?: boolean): Promise<void>
  on<K extends keyof EngineEvents>(event: K, listener: EngineEvents[K]): void
  off<K extends keyof EngineEvents>(event: K, listener: EngineEvents[K]): void
}
