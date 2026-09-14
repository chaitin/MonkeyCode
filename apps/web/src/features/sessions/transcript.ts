import type { SessionHistoryPage, SessionStateNotification, SessionFileChange } from '@monkeyai/protocol'
import type { PlanEntry, SessionNotification } from '@agentclientprotocol/sdk'
import type { SessionSummary, SessionView, ViewMessage, ViewToolCall } from './types'

// 会话投影的纯函数 reducer：输入旧 view 和一条通知，输出新 view，不碰 store，也不发请求。
// 正文、思考、工具按事件顺序追加为 parts，只合并相邻的同类文本块；工具后续更新只改工具数据，不改块的位置。

export interface TranscriptIds {
  nextId(prefix: string): string
  now(): number
}

let seq = 0
export const defaultIds: TranscriptIds = {
  nextId: (prefix) => `${prefix}-${Date.now()}-${++seq}`,
  now: () => Date.now(),
}

export const emptyView = (id: string, cwd: string): SessionView => ({
  id,
  cwd,
  title: '',
  thinking: null,
  configuring: false,
  mode: 'auto',
  status: 'created',
  messages: [],
  toolCalls: {},
  plan: [],
  files: [],
  ask: null,
  question: null,
  hasMore: false,
  nextCursor: null,
  historyCursor: null,
  newerCursors: [],
  loadingHistory: false,
  newMessages: false,
  sending: false,
})

export function appendText(message: ViewMessage, type: 'text' | 'thought', text: string): ViewMessage {
  if (!text) return message
  const last = message.parts.at(-1)
  return {
    ...message,
    parts: last?.type === type ? [...message.parts.slice(0, -1), { type, text: last.text + text }] : [...message.parts, { type, text }],
  }
}

/** 拿到当前正在生成的 assistant 消息，没有就补一条 */
function withAssistant(v: SessionView, fn: (m: ViewMessage) => ViewMessage, ids: TranscriptIds, messageId?: string, at?: number): SessionView {
  const last = v.messages.at(-1)
  if (last?.role === 'assistant' && (!messageId || last.id === messageId || last.parts.length === 0))
    return { ...v, messages: [...v.messages.slice(0, -1), fn({ ...last, id: messageId ?? last.id, at: at ?? last.at })] }
  return { ...v, messages: [...v.messages, fn({ id: messageId ?? ids.nextId('a'), role: 'assistant', at: at ?? ids.now(), parts: [] })] }
}

/** 回看历史时这些更新照常生效，其它更新只标记"有新消息"，等用户回到最新页再加载 */
const PASSIVE_UPDATES = new Set(['session_info_update', 'current_mode_update', 'usage_update', 'plan'])

type ToolUpdate = Extract<SessionNotification['update'], { sessionUpdate: 'tool_call' | 'tool_call_update' }>

/** 合并一次工具通知：输出可能被运行时截断，截断标记与完整长度放在 _meta 里 */
export function mergeToolCall(prev: ViewToolCall | undefined, u: ToolUpdate, meta: Record<string, unknown> | undefined): ViewToolCall {
  const base: ViewToolCall = prev ?? { id: u.toolCallId, title: u.title ?? u.toolCallId, status: 'pending' }
  const output =
    u.rawOutput !== undefined
      ? typeof u.rawOutput === 'string'
        ? u.rawOutput
        : JSON.stringify(u.rawOutput)
      : u.content?.map((c) => (c.type === 'content' && c.content.type === 'text' ? c.content.text : '')).join('')
  const truncation =
    output === undefined
      ? {}
      : {
          outputTruncated: meta?.outputTruncated === true,
          outputLength: typeof meta?.outputLength === 'number' ? meta.outputLength : meta?.outputTruncated === true ? base.outputLength : output.length,
        }
  return {
    ...base,
    title: u.title ?? base.title,
    name: u.name ?? base.name,
    kind: u.kind ?? base.kind,
    status: u.status ?? base.status,
    input: u.rawInput ?? base.input,
    output: output ?? base.output,
    ...truncation,
  }
}

/** session/update 对单个会话 view 的影响；没有 view 时调用方不用调这个函数 */
export function applyUpdate(view: SessionView, notification: SessionNotification, ids: TranscriptIds = defaultIds): SessionView {
  const { update: u, _meta } = notification
  let v = view
  if (Array.isArray(_meta?.files)) v = { ...v, files: _meta.files as unknown as SessionFileChange[] }
  if (v.historyCursor && !PASSIVE_UPDATES.has(u.sessionUpdate)) return { ...v, newMessages: true }
  const messageId = typeof _meta?.messageId === 'string' ? _meta.messageId : undefined
  const messageAt = typeof _meta?.messageAt === 'number' && Number.isFinite(_meta.messageAt) ? _meta.messageAt : undefined
  const assistant = (fn: (m: ViewMessage) => ViewMessage) => withAssistant(v, fn, ids, messageId, messageAt)
  switch (u.sessionUpdate) {
    case 'agent_message_chunk': {
      if (u.content.type !== 'text') return v
      const text = u.content.text
      return assistant((m) => appendText(m, 'text', text))
    }
    case 'agent_thought_chunk': {
      if (u.content.type !== 'text') return v
      const text = u.content.text
      return assistant((m) => appendText(m, 'thought', text))
    }
    case 'user_message_chunk': {
      const last = v.messages.at(-1)
      const sameMessage = last?.role === 'user' && last.id === messageId
      if (u.content.type === 'text') {
        const text = u.content.text
        return sameMessage
          ? { ...v, messages: [...v.messages.slice(0, -1), appendText(last, 'text', text)] }
          : { ...v, messages: [...v.messages, { id: messageId ?? ids.nextId('u'), role: 'user', at: messageAt ?? ids.now(), parts: [{ type: 'text', text }] }] }
      }
      if (u.content.type === 'resource_link') {
        const file = { type: 'file' as const, name: u.content.name, uri: u.content.uri }
        return sameMessage
          ? { ...v, messages: [...v.messages.slice(0, -1), { ...last, parts: [...last.parts, file] }] }
          : { ...v, messages: [...v.messages, { id: messageId ?? ids.nextId('u'), role: 'user', at: messageAt ?? ids.now(), parts: [file] }] }
      }
      return v
    }
    case 'tool_call':
    case 'tool_call_update': {
      const next = mergeToolCall(v.toolCalls[u.toolCallId], u, _meta as Record<string, unknown> | undefined)
      const attached = v.messages.some((m) => m.parts.some((part) => part.type === 'tool_call' && part.toolCallId === next.id))
      const base = { ...v, toolCalls: { ...v.toolCalls, [next.id]: next } }
      const result = attached ? base : withAssistant(base, (m) => ({ ...m, parts: [...m.parts, { type: 'tool_call', toolCallId: next.id }] }), ids, messageId, messageAt)
      return Array.isArray(_meta?.messageFiles) && messageId
        ? { ...result, messages: result.messages.map((message) => (message.id === messageId ? { ...message, files: _meta.messageFiles as unknown as SessionFileChange[] } : message)) }
        : result
    }
    case 'plan':
      return { ...v, plan: u.entries }
    case 'usage_update':
      return { ...v, context: { used: u.used, size: u.size } }
    case 'session_info_update':
      return typeof u.title === 'string' ? { ...v, title: u.title } : v
    case 'current_mode_update':
      return { ...v, mode: u.currentModeId }
    default:
      return v
  }
}

/** session/update 对会话列表摘要的影响；和 view 是否存在无关 */
export function summaryFromUpdate(notification: SessionNotification): Partial<SessionSummary> | null {
  const u = notification.update
  if (u.sessionUpdate !== 'session_info_update') return null
  return {
    ...(typeof u.title === 'string' ? { title: u.title } : {}),
    ...(typeof u.updatedAt === 'string' ? { updatedAt: u.updatedAt } : {}),
  }
}

/** 运行时的会话状态通知：只改 view 的元信息，不动消息 */
export function applyState(view: SessionView, notification: SessionStateNotification): SessionView {
  const { state } = notification
  return {
    ...view,
    ...(state.status ? { status: state.status } : {}),
    ...(state.title === undefined ? {} : { title: state.title }),
    ...(state.model ? { model: state.model } : {}),
    ...(Object.hasOwn(state, 'expertId') ? { expertId: state.expertId } : {}),
    ...(Object.hasOwn(state, 'thinking') ? { thinking: state.thinking ?? null } : {}),
    ...(state.mode ? { mode: state.mode } : {}),
    ...(state.context ? { context: { used: state.context.used, size: state.context.window } } : {}),
    ...(state.files ? { files: state.files } : {}),
    ...(state.lastError !== undefined || state.status === 'running' ? { error: state.lastError } : {}),
  }
}

export function summaryFromState(notification: SessionStateNotification): Partial<SessionSummary> | null {
  const { state } = notification
  if (!state.status && state.title === undefined && state.updatedAt === undefined) return null
  return {
    ...(state.status ? { status: state.status } : {}),
    ...(state.title === undefined ? {} : { title: state.title }),
    ...(state.updatedAt === undefined ? {} : { updatedAt: state.updatedAt }),
  }
}

export type BufferedEvent = { type: 'update'; value: SessionNotification; seq: number } | { type: 'state'; value: SessionStateNotification; seq: number }

/**
 * 历史页加载期间到达的实时事件：序号不大于页面事件序号的已经包含在页面里，丢掉；
 * 其余按到达顺序回放。同一个引擎事件可能拆成多条更新并共用一个序号，所以只按边界比较，不去重。
 */
export function replayable(events: BufferedEvent[], pageEventSeq: number): BufferedEvent[] {
  return events.filter((event) => event.seq > pageEventSeq)
}

/** 一页历史落进 view：保留分页游标，实时缓冲里有正文更新时标记"有新消息" */
export function applyPage(view: SessionView, page: SessionHistoryPage, cursor: string | null, newerCursors: (string | null)[], buffered: BufferedEvent[]): SessionView {
  const info = page.session
  return {
    ...view,
    title: info.title ?? '',
    cwd: info.cwd,
    isDefaultWorkspace: info.isDefaultWorkspace,
    projectId: info.projectId,
    model: info.model,
    expertId: info.expertId,
    thinking: info.thinking ?? null,
    mode: info.mode,
    status: info.status,
    // 本客户端的 prompt 还在进行时，最新页可能还没包含刚发出的用户消息（运行时尚未记录），
    // 这时保留本地已摆上的消息；prompt 结束后 send 会再拉一次权威的页面
    messages: view.sending && !cursor ? view.messages : page.messages,
    toolCalls: view.sending && !cursor ? view.toolCalls : page.toolCalls,
    context: info.context ? { used: info.context.used, size: info.context.window } : undefined,
    plan: (info.plan ?? []) as PlanEntry[],
    files: info.files ?? [],
    hasMore: page.hasMore,
    nextCursor: page.nextCursor,
    historyCursor: cursor,
    newerCursors,
    error: info.lastError,
    loadingHistory: false,
    historyError: undefined,
    newMessages: Boolean(cursor && (view.newMessages || buffered.some((event) => event.type === 'update' || event.value.finish))),
  }
}

export function summaryFromPage(page: SessionHistoryPage): Partial<SessionSummary> {
  const info = page.session
  return { title: info.title ?? '', status: info.status, updatedAt: info.updatedAt }
}
