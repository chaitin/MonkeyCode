import type { ModelThinking } from './models'

export interface NewSessionOptions {
  projectId?: string
  profile?: string
  model?: string
  thinking?: ModelThinking | null
  mode?: SessionPermissionMode
}

export type SessionPermissionMode = 'auto' | 'default' | 'plan' | 'bypassPermissions'

export type SessionStatus = 'created' | 'running' | 'idle' | 'interrupted' | 'error'
export type ToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

export interface StoredToolCall {
  id: string
  name: string
  title: string
  kind: string
  status: ToolStatus
  input?: unknown
  output?: string
  isError?: boolean
  startedAt: number
  endedAt?: number
}

/** 按首次出现的事件顺序排列；工具后续更新只修改工具数据，不改变块的位置。 */
export type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'thought'; text: string }
  | { type: 'tool_call'; toolCallId: string }
  | { type: 'file'; name: string; uri: string }

export interface StoredMessage {
  id: string
  role: 'user' | 'assistant'
  at: number
  parts: MessagePart[]
}

export interface SessionInfo {
  id: string
  projectId?: string
  cwd: string
  /** 未选择项目或文件夹时，由应用为此会话建立独立工作区。 */
  isDefaultWorkspace?: boolean
  title?: string
  /** 首条输入仅作占位；手动命名后不再被引擎的自动摘要覆盖。 */
  titleSource?: 'prompt' | 'agent' | 'user'
  /** 服务端模型资源 ID */
  model?: string
  /** 当前会话的思考设置；null 表示使用模型默认值。 */
  thinking?: ModelThinking | null
  mode: string
  status: SessionStatus
  createdAt: string
  updatedAt: string
  context?: { used: number; window: number }
  lastError?: string
  plan?: { content: string; status: string; priority: string }[]
}

/** 引擎在线路上传输的 JSON-RPC 消息；保留未知字段。 */
export interface EngineMessage {
  jsonrpc: '2.0'
  id?: number | string | null
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
  [key: string]: unknown
}

/** 日志信封只添加接收顺序、时间和方向，message 保持引擎原始字段。 */
export interface SessionEvent {
  version: 1
  seq: number
  at: string
  /** 相对 runtime：in 来自引擎，out 发往引擎。 */
  direction: 'in' | 'out'
  message: EngineMessage
  /** JSON-RPC 响应不带 method，用它关联实际请求的方法。 */
  requestMethod?: string
}

export interface SessionHistoryPage {
  session: SessionInfo
  messages: StoredMessage[]
  toolCalls: Record<string, StoredToolCall>
  hasMore: boolean
  nextCursor: string | null
  /** UI 视图修订号，包含原始消息和本机元信息更新。 */
  eventSeq: number
}

export interface SessionStateNotification {
  sessionId: string
  state: Partial<SessionInfo>
  finish: boolean
  eventSeq: number
}
