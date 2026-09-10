import type { SessionEvent, SessionInfo, StoredMessage, StoredToolCall } from '@monkeyai/protocol'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { toolKind, toolTitle } from '../engines/ohmyagent/tool-display.ts'
import { mergeFileChanges, successfulFileChanges } from './file-changes.ts'
import { splitAttachmentMessage } from './attachments.ts'

export interface PendingTurn {
  id: string
  from: number
  messages: StoredMessage[]
  toolCalls: Record<string, StoredToolCall>
  streamed: string
}
export interface ProjectionState {
  info: SessionInfo
  pending: PendingTurn | null
}
export const REPLAY_VERSION = 7
export interface ReplayRecord {
  version: typeof REPLAY_VERSION
  from_seq: number
  to_seq: number
  message: StoredMessage
  toolCalls: Record<string, StoredToolCall>
}

function pending(state: ProjectionState, event: SessionEvent): PendingTurn {
  if (!state.pending) {
    const id = 'turn-' + event.seq
    state.pending = { id, from: event.seq, messages: [{ id: 'a-' + id, role: 'assistant', at: Date.parse(event.at), parts: [] }], toolCalls: {}, streamed: '' }
  }
  return state.pending
}

function appendText(turn: PendingTurn, type: 'text' | 'thought', text: string): void {
  if (!text) return
  const message = turn.messages.at(-1)!
  const last = message.parts.at(-1)
  if (last?.type === type) last.text += text
  else message.parts.push({ type, text })
}

/** 完成派生投影，不向原始日志添加任何合成事件。 */
export function finishProjection(state: ProjectionState, seq: number, at: string): ReplayRecord[] {
  const turn = state.pending
  state.pending = null
  if (!turn) return []
  if (state.info.status === 'interrupted' || state.info.status === 'error') {
    for (const tool of Object.values(turn.toolCalls)) {
      if (tool.status !== 'pending' && tool.status !== 'in_progress') continue
      tool.status = 'failed'
      tool.isError = true
      tool.endedAt = Date.parse(at)
    }
  }
  return turn.messages.map((message) => ({
    version: REPLAY_VERSION,
    from_seq: turn.from,
    to_seq: seq,
    message,
    toolCalls: Object.fromEntries(
      message.parts.flatMap((part) => (part.type === 'tool_call' && turn.toolCalls[part.toolCallId] ? [[part.toolCallId, turn.toolCalls[part.toolCallId]]] : [])),
    ),
  }))
}

/** 直接消费引擎原始 JSON-RPC；实时持久化和恢复共用，不依赖 ACP 通知。 */
export function projectEvent(state: ProjectionState, event: SessionEvent): ReplayRecord[] {
  const previousAt = state.info.updatedAt
  state.info.updatedAt = event.at
  const message = event.message
  const method = message.method ?? event.requestMethod
  const params = message.params ?? {}
  // 子代理的完整原始消息保留在日志中，展示投影不混入主会话。
  if (params.parent_session_id || (typeof params.session_id === 'string' && params.session_id !== state.info.id)) return []

  if (method === 'session/sendMessage' && event.direction === 'out') {
    const records: ReplayRecord[] = []
    // 前一轮没有结束通知时，在新输入之前收口。
    if (state.pending) {
      state.info.status = 'interrupted'
      records.push(...finishProjection(state, event.seq - 1, previousAt))
    }
    const turn = pending(state, event)
    const input = splitAttachmentMessage(String(params.message ?? ''), state.info.cwd)
    const text = input.text
    const legacyFiles = Array.isArray(params.mentions)
      ? params.mentions.flatMap((mention) => {
          if (mention?.type !== 'file' || typeof mention.path !== 'string') return []
          const path = resolve(state.info.cwd, mention.path)
          return [{ type: 'file' as const, name: basename(path), uri: pathToFileURL(path).href }]
        })
      : []
    const files = [...input.files, ...legacyFiles]
    turn.messages.unshift({ id: 'u-' + turn.id, role: 'user', at: Date.parse(event.at), parts: [...(text ? [{ type: 'text' as const, text }] : []), ...files] })
    if (!state.info.title) {
      state.info.title = (text || files[0]?.name || '').replace(/\s+/g, ' ').slice(0, 60)
      state.info.titleSource = 'prompt'
    }
    state.info.status = 'running'
    delete state.info.lastError
    return records
  }
  if (method === 'session/sendMessage' && event.direction === 'in' && message.error) {
    state.info.status = 'error'
    state.info.lastError = message.error.message
    return finishProjection(state, event.seq, event.at)
  }
  if (method === 'session/switchMode' && event.direction === 'in' && !message.error) {
    const result = message.result as { permission_mode?: string } | undefined
    if (result?.permission_mode) state.info.mode = result.permission_mode
    return []
  }
  if (method === 'turn/started') {
    pending(state, event)
    state.info.status = 'running'
    delete state.info.lastError
    return []
  }
  if (method === 'turn/stopped') {
    if (typeof params.context_used === 'number' && typeof params.context_window === 'number') state.info.context = { used: params.context_used, window: params.context_window }
    state.info.status = params.stop_reason === 'interrupted' ? 'interrupted' : params.stop_reason === 'error' ? 'error' : 'idle'
    if (state.info.status === 'error') state.info.lastError = String(params.error || 'turn failed')
    return finishProjection(state, event.seq, event.at)
  }
  if (method !== 'event/stream') return []
  const data = (params.data ?? {}) as Record<string, any>
  const standalone = !state.pending && state.info.status !== 'running'
  switch (params.type) {
    case 'user_message': {
      const turn = pending(state, event)
      // session/sendMessage 已记录输入，原始 user_message 回声不重复展示。
      if (!turn.messages.some((m) => m.role === 'user')) {
        const text = String(data.message ?? '')
        turn.messages.unshift({ id: 'u-' + turn.id, role: 'user', at: Date.parse(event.at), parts: [{ type: 'text', text }] })
        if (!state.info.title) {
          state.info.title = text.replace(/\s+/g, ' ').slice(0, 60)
          state.info.titleSource = 'prompt'
        }
      }
      state.info.status = 'running'
      return []
    }
    case 'model_delta': {
      if (!data.text) break
      const turn = pending(state, event)
      turn.streamed += String(data.text)
      appendText(turn, 'text', String(data.text))
      break
    }
    case 'thinking_delta':
      if (data.text) appendText(pending(state, event), 'thought', String(data.text))
      break
    case 'model_done': {
      const turn = state.pending
      if (!turn) break
      const full = String(data.text ?? '')
      if (full.startsWith(turn.streamed)) appendText(turn, 'text', full.slice(turn.streamed.length))
      turn.streamed = ''
      break
    }
    case 'tool_call':
    case 'tool_result':
    case 'agent_result': {
      const turn = pending(state, event)
      const id = String(params.type === 'tool_call' ? (data.id ?? params.tool_call_id) : (params.tool_call_id ?? data.id ?? ''))
      const old = turn.toolCalls[id]
      const name = String(data.name ?? old?.name ?? '')
      const tool: StoredToolCall = old ?? {
        id,
        name,
        title: toolTitle(name, data.input),
        kind: toolKind(name),
        status: 'in_progress',
        input: data.input,
        startedAt: Date.parse(event.at),
      }
      if (params.type !== 'tool_call') {
        tool.status = data.is_error || data.status === 'error' ? 'failed' : 'completed'
        tool.isError = tool.status === 'failed'
        tool.output = typeof data.content === 'string' ? data.content : JSON.stringify(data.content ?? '')
        tool.endedAt = Date.parse(event.at)
      }
      turn.toolCalls[id] = tool
      if (!old) turn.messages.at(-1)!.parts.push({ type: 'tool_call', toolCallId: id })
      const current = turn.messages.at(-1)!
      const files = successfulFileChanges(tool, state.info.cwd, current.id)
      if (files.length) {
        current.files = mergeFileChanges(current.files ?? [], files)
        state.info.files = mergeFileChanges(state.info.files ?? [], files)
      }
      break
    }
    case 'todo_update':
      state.info.plan = (data.todos ?? []).map((t: Record<string, unknown>) => ({
        content: String(t.subject ?? t.content ?? t.title ?? t.description ?? ''),
        status: t.status === 'completed' || t.status === 'done' ? 'completed' : t.status === 'in_progress' ? 'in_progress' : 'pending',
        priority: 'medium',
      }))
      break
    case 'usage':
      if (typeof data.context_used === 'number' && typeof data.context_window === 'number') state.info.context = { used: data.context_used, window: data.context_window }
      break
    case 'session_summary': {
      const title = typeof data.summary === 'string' ? data.summary.trim() : ''
      if (title && state.info.titleSource !== 'user') {
        state.info.title = title
        state.info.titleSource = 'agent'
      }
      break
    }
    case 'send_user_message':
      if (data.message) appendText(pending(state, event), 'text', String(data.message))
      break
    case 'task_notification':
      appendText(
        pending(state, event),
        'thought',
        '后台任务「' + String(data.description ?? data.agent_type ?? '子代理') + '」' + (data.status === 'completed' ? '完成' : String(data.status ?? '')),
      )
      break
    case 'error':
      if (data.kind === 'transient_retry') appendText(pending(state, event), 'thought', '上游暂时出错，正在重试（第 ' + data.attempt + ' 次）')
      else {
        state.info.lastError = String(data.error ?? '')
        appendText(pending(state, event), 'text', '\n\n⚠️ ' + state.info.lastError)
      }
      break
  }
  return standalone && state.pending ? finishProjection(state, event.seq, event.at) : []
}
