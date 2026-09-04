// 引擎接口：运行时对外讲 ACP，对内通过这个接口驱动具体引擎。第一个引擎是 ohmyagent。
// 事件语义尽量贴近 ACP，翻译在各引擎适配器内部完成。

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
}

export interface EngineCreateSessionParams {
  cwd: string
  model?: string
  permissionMode?: PermissionMode
  resume?: string
}

export interface EngineTurnStopped {
  sessionId: string
  stopReason: 'complete' | 'interrupted' | 'error' | 'max_turns'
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

export interface EngineQuestionRequest {
  requestId: string
  sessionId: string
  questions: unknown[]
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
  createSession(params: EngineCreateSessionParams): Promise<EngineSession>
  sendMessage(sessionId: string, message: string, mentions?: { type: 'file'; path: string }[]): Promise<void>
  cancel(sessionId: string): Promise<{ stopped: boolean }>
  destroySession(sessionId: string): Promise<void>
  switchMode(sessionId: string, mode: PermissionMode): Promise<PermissionMode>
  switchModel(sessionId: string, model: string): Promise<{ model: string; contextWindow?: number }>
  listSessions(): Promise<{ id: string; cwd?: string; model?: string; lastActive?: number; summary?: string }[]>
  respondPermission(requestId: string, approved: boolean, remember?: boolean): Promise<void>
  respondQuestion(requestId: string, answers: unknown[], cancelled?: boolean): Promise<void>
  on<K extends keyof EngineEvents>(event: K, listener: EngineEvents[K]): void
  off<K extends keyof EngineEvents>(event: K, listener: EngineEvents[K]): void
}
