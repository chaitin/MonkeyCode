import { collapseWhitespace, truncateCodePoints, type SessionEvent, type SessionInfo, type StoredMessage, type StoredToolCall } from '@monkeyai/protocol'
import { toolKind, toolTitle } from '../engines/ohmyagent/tool-display.ts'
import { taskNotificationSubject, taskNotificationText } from '../engines/ohmyagent/task-notification.ts'
import { compactionPart } from '../engines/ohmyagent/compaction.ts'
import { engineErrorReason, errorPart } from '../engines/ohmyagent/errors.ts'
import { toolUseSummary } from '../engines/ohmyagent/tool-summary.ts'
import { mergeFileChanges, successfulFileChanges } from './file-changes.ts'
import { applyTaskNotification, launchAgentTask, settleTask, stopForegroundTasks } from './session-tasks.ts'
import { splitAttachmentMessage } from './attachments.ts'

export interface PendingTurn {
  id: string
  from: number
  messages: StoredMessage[]
  toolCalls: Record<string, StoredToolCall>
  streamed: string
  requestId?: string | number | null
  /** 本轮已经作为 ErrorPart 记进转录的错误。turn/stopped 常用同一个字符串再报一次，据此判重 */
  errorReason?: string
}
export interface ProjectionState {
  info: SessionInfo
  pending: PendingTurn | null
  /** busy 竞争时先保留原轮次；只有明确接受新输入才替换它。 */
  pendingInput?: { event: SessionEvent; previousAt: string }
}
export const REPLAY_VERSION = 11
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
    state.pending = { id, from: event.seq, messages: [{ id: 'a-' + id, role: 'assistant', at: Date.parse(event.at), parts: [], ...(event.message.params?.source === 'notification' ? { origin: { type: 'notification' as const } } : {}) }], toolCalls: {}, streamed: '' }
  }
  // 回复的占位和用户输入建在同一个事件上；时间戳要跟着自己最后一段内容走，否则它一直显示用户按下发送的那一刻。
  const last = state.pending.messages.at(-1)
  if (last?.role === 'assistant') last.at = Date.parse(event.at)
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
  for (const message of turn.messages) {
    if (message.origin?.type === 'steer' && message.origin.state === 'received') message.origin = { type: 'steer', state: 'deferred' }
  }
  // 前台子代理随轮次一起结束
  stopForegroundTasks(state.info, Date.parse(at))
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

/** 用提问当标题：空白折叠后取前 60 个码点 */
const promptTitle = (text: string) => truncateCodePoints(collapseWhitespace(text), 60)

/** 手动命名会覆盖 title；清空时从事件日志找回自动标题：最近一次引擎摘要，没有就用首条输入。 */
export function titleFromEvents(info: Pick<SessionInfo, 'id' | 'cwd'>, newestFirst: Iterable<SessionEvent>): Pick<SessionInfo, 'title' | 'titleSource'> | undefined {
  let prompt = ''
  for (const event of newestFirst) {
    const params = event.message.params ?? {}
    if (typeof params.session_id === 'string' && params.session_id !== info.id) continue
    const method = event.message.method ?? event.requestMethod
    if (method === 'session/sendMessage' && event.direction === 'out') {
      const { text, files } = splitAttachmentMessage(String(params.message ?? ''), info.cwd)
      prompt = text || files[0]?.name || prompt
    } else if (method === 'event/stream') {
      const data = (params.data ?? {}) as Record<string, any>
      const summary = typeof data.summary === 'string' ? data.summary.trim() : ''
      if (params.type === 'session_summary' && summary) return { title: summary, titleSource: 'agent' }
      if (params.type === 'user_message' && data.source !== 'steer' && data.message) prompt = String(data.message)
    }
  }
  return prompt ? { title: promptTitle(prompt), titleSource: 'prompt' } : undefined
}

function beginInput(state: ProjectionState, event: SessionEvent, previousAt: string): ReplayRecord[] {
  const records: ReplayRecord[] = []
  if (state.pending) {
    state.info.status = 'interrupted'
    records.push(...finishProjection(state, event.seq - 1, previousAt))
  }
  const turn = pending(state, event)
  turn.requestId = event.message.id
  const { text, files, canvasNodes } = splitAttachmentMessage(String(event.message.params?.message ?? ''), state.info.cwd)
  turn.messages.unshift({ id: 'u-' + turn.id, role: 'user', at: Date.parse(event.at), parts: [...canvasNodes.map(node => ({ type: 'canvas_node' as const, ...node })), ...(text ? [{ type: 'text' as const, text }] : []), ...files], ...(event.queueMessageId ? { queueMessageId: event.queueMessageId } : {}) })
  if (!state.info.title) {
    state.info.title = promptTitle(text || files[0]?.name || '')
    state.info.titleSource = 'prompt'
  }
  state.info.status = 'running'
  delete state.info.lastError
  return records
}

/** 直接消费引擎原始 JSON-RPC；实时持久化和恢复共用，不依赖 ACP 通知。 */
export function projectEvent(state: ProjectionState, event: SessionEvent): ReplayRecord[] {
  const previousAt = state.info.updatedAt
  state.info.updatedAt = event.at
  const message = event.message
  const method = message.method ?? event.requestMethod
  const params = message.params ?? {}
  // 子代理的事件记在它自己的子会话里（带 parent_session_id 的 session_id 就是子会话 id）；别的会话的消息不投影
  if (typeof params.session_id === 'string' && params.session_id !== state.info.id) return []

  if (method === 'session/sendMessage' && event.direction === 'out') {
    if (state.pending && state.pending.requestId === undefined) {
      state.pendingInput = { event, previousAt }
      return []
    }
    return beginInput(state, event, previousAt)
  }
  if (method === 'session/sendMessage' && event.direction === 'in') {
    const proposed = state.pendingInput
    if (proposed && proposed.event.message.id === message.id) {
      delete state.pendingInput
      return message.error ? [] : beginInput(state, proposed.event, proposed.previousAt)
    }
    if (message.error && state.pending?.requestId === message.id) {
      state.pending = null
      state.info.status = 'error'
      state.info.lastError = message.error.message
    }
    return []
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
    if (state.info.status === 'error') {
      // 引擎发完 error 事件后通常还用同一个字符串收尾（loop.go 的 emit 与 RunResult 同源）：
      // 认出是同一条就沿用「已在转录里」，否则说明转录里没有痕迹，得留给横幅
      const reason = engineErrorReason(params.error) || 'turn failed'
      state.info.lastError = reason
      state.info.lastErrorInTranscript = reason === state.pending?.errorReason
    } else {
      // 正常或被打断收尾：上一轮的错误别挂着不走
      delete state.info.lastError
      delete state.info.lastErrorInTranscript
    }
    return finishProjection(state, event.seq, event.at)
  }
  if (method !== 'event/stream') return []
  const data = (params.data ?? {}) as Record<string, any>
  const standalone = !state.pending && state.info.status !== 'running'
  // 原生引擎在下一次模型调用前接收 steer；结束清理也会发 user_message，因此单凭接收事件不能宣称已应用。
  // 上下文溢出重试没有新的 model_start，用后续模型输出补齐确认。
  if (['model_start', 'model_delta', 'thinking_delta', 'model_done'].includes(String(params.type))) {
    for (const message of state.pending?.messages ?? []) {
      if (message.origin?.type === 'steer' && message.origin.state === 'received') message.origin = { type: 'steer', state: 'applied', appliedAt: Date.parse(event.at) }
    }
  }
  switch (params.type) {
    case 'user_message': {
      const turn = pending(state, event)
      if (data.source === 'steer') {
        const { text, files, canvasNodes } = splitAttachmentMessage(String(data.message ?? ''), state.info.cwd)
        const last = turn.messages.at(-1)
        if (last?.role === 'assistant' && !last.parts.length) turn.messages.pop()
        turn.messages.push(
          { id: 'u-steer-' + event.seq, role: 'user', at: Date.parse(event.at), parts: [...canvasNodes.map(node => ({ type: 'canvas_node' as const, ...node })), ...(text ? [{ type: 'text' as const, text }] : []), ...files], origin: { type: 'steer', state: 'received' }, ...(event.queueMessageId ? { queueMessageId: event.queueMessageId } : {}) },
          { id: 'a-steer-' + event.seq, role: 'assistant', at: Date.parse(event.at), parts: [] },
        )
        turn.streamed = ''
        return []
      }
      // session/sendMessage 已记录输入，原始 user_message 回声不重复展示。
      if (!turn.messages.some((m) => m.role === 'user')) {
        const text = String(data.message ?? '')
        turn.messages.unshift({ id: 'u-' + turn.id, role: 'user', at: Date.parse(event.at), parts: [{ type: 'text', text }] })
        if (!state.info.title) {
          state.info.title = promptTitle(text)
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
        settleTask(state.info, tool, tool.endedAt)
      } else launchAgentTask(state.info, tool, tool.startedAt)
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
    case 'task_notification': {
      applyTaskNotification(state.info, data, Date.parse(event.at))
      const turn = pending(state, event)
      appendText(turn, 'thought', taskNotificationText(data))
      // 记下是哪些任务唤醒了这一轮，界面的续跑分隔线据此说明原因
      const origin = turn.messages.find((m) => m.origin?.type === 'notification')?.origin
      if (origin?.type === 'notification') origin.tasks = [...(origin.tasks ?? []), { type: data.task_type === 'process' ? 'process' : 'agent', subject: taskNotificationSubject(data), status: String(data.status ?? '') }]
      break
    }
    // 批次小结在整批工具跑完后才到，此时后续正文可能已经追加：挂回工具记录本身，不做成新的消息片段。
    // 这样它跟着工具卡进同一条回放记录，steer 中途换消息也不会与自己的工具卡走散。
    // 展示开关只管下发，投影一律照记：关掉再打开，历史仍然完整。
    case 'tool_use_summary': {
      const turn = state.pending
      const summary = toolUseSummary(data)
      if (!turn || !summary) break
      for (const id of summary.toolCallIds) {
        const tool = turn.toolCalls[id]
        if (tool) tool.summary = summary.summary
      }
      break
    }
    // tool_progress_summary 是瞬态进度快照，不进历史，这里故意不处理
    case 'compaction': {
      // 轮次中的自动压缩留在当前回复里；空闲时的手动压缩自成一条记录
      const part = compactionPart(data)
      if (part) pending(state, event).messages.at(-1)!.parts.push(part)
      break
    }
    case 'error': {
      if (data.kind === 'transient_retry') {
        appendText(pending(state, event), 'thought', '上游暂时出错，正在重试（第 ' + data.attempt + ' 次）')
        break
      }
      // 错误自成一段，不并进正文：既不该混在模型的话里，也不该被当成正文复制走
      const part = errorPart(data.error)
      if (!part) break
      const turn = pending(state, event)
      turn.messages.at(-1)!.parts.push(part)
      turn.errorReason = part.reason
      state.info.lastError = part.reason
      state.info.lastErrorInTranscript = true
      break
    }
  }
  return standalone && state.pending ? finishProjection(state, event.seq, event.at) : []
}
