import type { ModelThinking } from './models'
import type { ResourcePreferences, ResourcePreferenceChange } from './runtime-resources'

export interface NewSessionOptions {
  projectId?: string
  profile?: string
  model?: string
  thinking?: ModelThinking | null
  mode?: SessionPermissionMode
  /** Choices made before the first message, applied to this session's defaults. */
  resourceChanges?: ResourcePreferenceChange[]
}

export type SessionPermissionMode = 'auto' | 'default' | 'plan' | 'bypassPermissions'

export type SessionStatus = 'created' | 'running' | 'idle' | 'interrupted' | 'error'
export type ToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

/** 成功的文件操作摘要，正文和修改内容仍保存在 replay 的工具记录里。 */
export interface SessionFileChange {
  path: string
  operation: 'created' | 'updated' | 'deleted'
  toolCallId: string
  messageId: string
}

export interface SessionFilePreview {
  path: string
  kind: 'text' | 'html' | 'markdown' | 'image' | 'unavailable'
  content?: string
  imageUrl?: string
  reason?: 'missing' | 'too_large' | 'binary' | 'not_file'
  tool?: StoredToolCall
}

export interface WorkspaceFileEntry { name: string; path: string; kind: 'directory' | 'file' | 'symlink' }
export interface WorkspaceDirectory { path: string; entries: WorkspaceFileEntry[]; nextOffset: number | null }
export interface WorkspaceChange { path: string; previousPath?: string; operation: 'created' | 'updated' | 'deleted' | 'renamed' | 'conflict'; staged: boolean }
export interface WorkspaceChanges { git: boolean; files: WorkspaceChange[] }
export interface WorkspaceDiff { path: string; diff: string; truncated: boolean; untracked: boolean }

/** 工具输出随会话更新与历史分页下发的上限；超出的部分按需经 `_monkeyai/session/tool_output` 读取 */
export const TOOL_OUTPUT_PREVIEW_CHARS = 64_000

export interface StoredToolCall {
  id: string
  name: string
  title: string
  kind: string
  status: ToolStatus
  input?: unknown
  /** 客户端拿到的可能是前 TOOL_OUTPUT_PREVIEW_CHARS 个字符；完整内容见 outputLength 与 tool_output 请求 */
  output?: string
  outputTruncated?: boolean
  outputLength?: number
  isError?: boolean
  startedAt: number
  endedAt?: number
}

/** `_monkeyai/session/tool_output`：读取某次工具调用的完整输出 */
export interface ToolOutputRequest { sessionId: string; toolCallId: string }
export interface ToolOutputResponse { output: string; length: number }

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
  files?: SessionFileChange[]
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
  expertId?: string
  resourceRevision?: number
  resourceIds?: string[]
  resourcePreferences?: ResourcePreferences
  resourcePreferencesRevision?: number
  mode: string
  status: SessionStatus
  createdAt: string
  updatedAt: string
  context?: { used: number; window: number }
  lastError?: string
  plan?: { content: string; status: string; priority: string }[]
  files?: SessionFileChange[]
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
