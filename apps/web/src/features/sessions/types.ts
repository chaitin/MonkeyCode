import type { StoredMessage, ModelThinking, SessionFileChange } from '@monkeyai/protocol'
import type { SessionNotificationScope } from '@monkeyai/host-bridge'
import type { PermissionOption, PlanEntry, RequestPermissionResponse, ToolCallUpdate } from '@agentclientprotocol/sdk'
import type { Question, QuestionResponse } from '@/services/acp'
import type { ToolCallView } from '@/entities/tool-call/types'

// 会话数据的前端投影类型：store、reducer、页面共用。

export type SessionStatus = 'created' | 'running' | 'idle' | 'interrupted' | 'error'

export interface SessionNotice {
  id: string
  sessionId: string
  kind: 'success' | 'request' | 'error'
  request?: 'approval' | 'input'
  requestId?: string
  scope: SessionNotificationScope | null
  message?: string
}

export interface SessionSummary {
  id: string
  projectId?: string
  cwd: string
  isDefaultWorkspace?: boolean
  title: string
  status: SessionStatus
  updatedAt: string
}

export type ViewToolCall = ToolCallView

export type ViewMessage = Pick<StoredMessage, 'id' | 'role' | 'at' | 'parts' | 'files'>

export interface PermissionAsk {
  id: string
  toolCall: ToolCallUpdate
  options: PermissionOption[]
  resolve: (r: RequestPermissionResponse) => void
}

export interface QuestionAsk {
  requestId: string
  questions: Question[]
  resolve: (r: QuestionResponse) => void
}

export interface SessionView {
  id: string
  projectId?: string
  cwd: string
  isDefaultWorkspace?: boolean
  title: string
  model?: string
  expertId?: string
  thinking: ModelThinking | null
  configuring: boolean
  mode: string
  status: SessionStatus
  messages: ViewMessage[]
  toolCalls: Record<string, ViewToolCall>
  plan: PlanEntry[]
  files: SessionFileChange[]
  context?: { used: number; size: number }
  ask: PermissionAsk | null
  question: QuestionAsk | null
  error?: string
  hasMore: boolean
  nextCursor: string | null
  historyCursor: string | null
  newerCursors: (string | null)[]
  loadingHistory: boolean
  historyError?: string
  newMessages: boolean
  /** 本客户端发出的 prompt 正在进行：本地已先摆上用户消息，运行时那边可能还没记录，历史页不能覆盖它 */
  sending: boolean
}
