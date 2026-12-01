/**
 * [INPUT]: 依赖历史页、会话事件、后台任务判定与工具视图转换。
 * [OUTPUT]: 按独立修订合并交付和真实轮次，旧历史不覆盖新事实；文件改动增量按路径合并并独立记录修订，旧状态及向前翻页不回退文件清单，历史与重连仍读取完整快照；合并消息、队列、执行标识和版本化专家/媒体选择，独立保留任务画布与设备文件引用；投影含专家身份、配置版本、设计类型、卡片预览及命令、子代理运行标记的跨窗口任务摘要，区分普通输入准备与插队占位，给出队列尚未记录的本地提交；消息复用共用正文与附件转换，从最新已加载区间提取由新到旧的输入历史，读取失败时暂停召回。压缩开始提示由最终结果原位替换，保留跳过、停止及成功记录的阈值与目标结果。 目标快照按引擎持久版本合并。 实时错误同时保留原因码与原始报错，旧通知可省略原文；历史兼容提醒独立成段，同一回复内按原文去重，不改变执行状态。 历史与实时状态均提取精简目标摘要，供正文回收后的通知使用。
 * 复制、搜索和复用消息时，按写入时的语言区分设计偏好与正文。
 * [POS]: 名称映射独立于消息分页，拒绝旧快照覆盖新名称；会话状态的纯转换层；助手资源分片保留独立附件与设备身份；不发出请求或修改持久数据。
 * 接受的任务快照恢复准确数量。任务详情失效时保留摘要，旧端未报告的命令状态回到未知。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { CompactionPart, SessionHistoryPage, SessionMessageNotification, SessionStateNotification, SessionFileChange, SessionQueueSnapshot, SessionToolProgressNotification, SessionToolSummaryNotification, SessionUpdatePosition, StoredMessage } from '@monkeyai/protocol'
import type { PlanEntry, SessionNotification } from '@agentclientprotocol/sdk'
import type { CanvasNodeReference, DeviceFileRef } from '@monkeyai/protocol'
import { readDesignPreferences } from './design-preference-history.ts'
import { latestGoal, codePointLength } from '@monkeyai/protocol'
import { designFromPayload } from '../../entities/design-canvas/design-state.ts'
import type { HistoryLoad, LoadedPage, LocalSubmission, SessionSummary, SessionView, ViewMessage, ViewToolCall } from './types'
import { runningTaskCounts } from './session-status.ts'
import { mergeDeliveries } from './deliverables.ts'
import type { SessionDeliveryNotification } from '@monkeyai/protocol'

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

function canvasNodeParts(value: unknown): Array<{ type: 'canvas_node' } & CanvasNodeReference> {
  if (!Array.isArray(value)) return []
  return value.flatMap(node => node && typeof node === 'object' && typeof node.id === 'string' && typeof node.title === 'string' && (node.nodeType === 'image' || node.nodeType === 'html' || node.nodeType === 'video' || node.nodeType === 'audio' || node.nodeType === 'text' || node.nodeType === 'media-project')
    ? [{ type: 'canvas_node' as const, id: node.id, title: node.title, nodeType: node.nodeType }]
    : [])
}

export const emptyView = (id: string, cwd: string): SessionView => ({
  readingMemory: { sessionId: id, expanded: new Set() },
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
  tasks: [],
  ask: null,
  question: null,
  olderCursor: null,
  newerCursor: null,
  pages: [],
  loading: null,
  newMessages: false,
  sending: false,
})

export function visibleUserParts(parts: ViewMessage['parts']): ViewMessage['parts'] {
  const nodeIds = new Set(parts.filter(part => part.type === 'canvas_node').map(part => part.id))
  return parts.filter(part => part.type !== 'file' || !part.canvasNodeId || !nodeIds.has(part.canvasNodeId))
}

export function userMessageBody(text: string) {
  return readDesignPreferences(text).body
}

/** 复用正文与普通附件；画布引用继续由当前选区提供，不复制旧的设计偏好。 */
export function userMessageDraft(message: ViewMessage) {
  return {
    text: message.parts.flatMap(part => part.type === 'text' ? [userMessageBody(part.text)] : []).join('\n\n'),
    files: message.parts.flatMap(part => part.type === 'file' && !part.canvasNodeId ? [{ name: part.name, uri: part.uri, fileRef: part.fileRef, ...(part.browserAnnotation ? { browserAnnotation: part.browserAnnotation } : {}) }] : []),
  }
}

/** 旧区间、同步中或读取失败时不启动浏览；待提交输入仍走队列编辑。 */
export function userInputHistory(view: SessionView) {
  if (view.newerCursor !== null || view.loading || view.newMessages) return undefined
  if (view.historyError || view.stateError || view.queueError || view.sending || view.submission || view.queue?.messages.length) return undefined
  const history: ReturnType<typeof userMessageDraft>[] = []
  for (let index = view.messages.length - 1; index >= 0; index--) {
    if (view.messages[index]!.role !== 'user') continue
    const draft = userMessageDraft(view.messages[index]!)
    if (draft.text || draft.files.length) history.push(draft)
  }
  return history.length ? history : undefined
}

/** 正在提交的普通消息显示在消息流里；队列仍负责持久化，收到引擎回显后才进入正式历史。 */
export function submittingMessage(queue?: SessionQueueSnapshot, messages: ViewMessage[] = [], creationPreview = false, directId?: string) {
  if (!queue?.submittingId) return undefined
  // 只延续本次空闲直发或创建交接；不能把自动重试、插队或另一窗口的准备当成本机直发。
  if (!queue.submittingMessageId && !(creationPreview && queue.preparationId) && queue.submittingId !== directId) return undefined
  return queue.messages.find(message => message.id === queue.submittingId && !message.steer && !messages.some(record => queue.submittingMessageId ? record.id === queue.submittingMessageId : record.role === 'user' && record.queueMessageId === message.id))
}

/** 只有最新区间承接直发预览；另一条正在上传或排队的消息不能借用它的位置。 */
export function localGoesInChat(view: Pick<SessionView, 'submission' | 'pendingArrival' | 'newerCursor'>, creationPreview: boolean) {
  return view.newerCursor === null && !!view.submission && (creationPreview || view.pendingArrival?.id === view.submission.id)
}

/** 入队确认前的本地消息：队列快照或历史一旦带上同 id 的条目，就改由它们显示，不重复占位。 */
export function localSubmission(view: Pick<SessionView, 'submission' | 'queue' | 'messages'>) {
  const submission = view.submission
  if (!submission) return undefined
  if (view.queue?.messages.some(message => message.id === submission.id)) return undefined
  if (view.messages.some(message => message.role === 'user' && message.queueMessageId === submission.id)) return undefined
  return submission
}

/** 还有字节没被执行设备确认的附件上传；全部确认后剩下的是完成受理和入队，按普通发送显示。 */
export function submissionUpload(submission: Pick<LocalSubmission, 'upload'>) {
  const upload = submission.upload
  return upload && (upload.index < upload.count || upload.sent < upload.total) ? upload : undefined
}

/** 前端最多累积这么多页历史；再往一端拼就从另一端整页丢弃 */
export const MAX_HISTORY_PAGES = 8

export function appendText(message: ViewMessage, type: 'text' | 'thought', text: string): ViewMessage {
  if (!text) return message
  const last = message.parts.at(-1)
  return {
    ...message,
    parts: last?.type === type ? [...message.parts.slice(0, -1), { type, text: last.text + text }] : [...message.parts, { type, text }],
  }
}

/** 拿到当前正在生成的 assistant 消息，没有就补一条 */
function withAssistant(v: SessionView, fn: (m: ViewMessage) => ViewMessage, ids: TranscriptIds, messageId?: string, at?: number, origin?: ViewMessage['origin'], startedAt?: number): SessionView {
  const index = messageId ? v.messages.findIndex(m => m.id === messageId && m.role === 'assistant') : v.messages.at(-1)?.role === 'assistant' ? v.messages.length - 1 : -1
  const existing = v.messages[index]
  // 起点随每条通知重复给出，值不变；流式中的已用时从它算起
  const stamp = { ...(origin ? { origin } : {}), ...(startedAt !== undefined ? { startedAt } : {}) }
  if (existing) return { ...v, messages: v.messages.map((m, i) => i === index ? fn({ ...m, at: at ?? m.at, ...stamp }) : m) }
  return { ...v, messages: [...v.messages, fn({ id: messageId ?? ids.nextId('a'), role: 'assistant', at: at ?? ids.now(), parts: [], ...stamp })] }
}

const snapshotPosition = (eventSeq: number): SessionUpdatePosition => ({ eventSeq, updateIndex: Number.MAX_SAFE_INTEGER })
const covered = (previous: SessionUpdatePosition | undefined, next: SessionUpdatePosition) => Boolean(previous && (previous.eventSeq > next.eventSeq || previous.eventSeq === next.eventSeq && previous.updateIndex >= next.updateIndex))

/** 快照与增量共用消息身份和版本；来源状态可能已经由更新的独立通知推进。 */
function snapshotMessage(previous: ViewMessage | undefined, message: StoredMessage, eventSeq: number, replaceContent = false): ViewMessage {
  const lastUpdate = snapshotPosition(eventSeq)
  if (!replaceContent && covered(previous?.lastUpdate, lastUpdate)) return previous!
  return { ...message, lastUpdate, ...(previous?.originSeq !== undefined && previous.originSeq > eventSeq ? { origin: previous.origin, originSeq: previous.originSeq } : { originSeq: eventSeq }) }
}

/** 完整消息只按 ID 替换；队列 ID 将确认和发送占位关联起来，不比较正文。 */
export function applyMessage(view: SessionView, notification: SessionMessageNotification): SessionView {
  if (view.newerCursor !== null) return view.newMessages ? view : { ...view, newMessages: true }
  const { message, eventSeq, toolCalls } = notification
  const index = view.messages.findIndex(m => m.id === message.id)
  const previous = view.messages[index]
  const next = snapshotMessage(previous, message, eventSeq)
  if (next === previous) return view
  return {
    ...view,
    messages: index < 0 ? [...view.messages, next] : view.messages.map((m, i) => i === index ? next : m),
    ...(toolCalls ? { toolCalls: { ...view.toolCalls, ...toolCalls } } : {}),
  }
}

/** 区间不在最新时这些更新照常生效，其它更新只标记"有新消息"，等用户回到最新再加载 */
const PASSIVE_UPDATES = new Set(['session_info_update', 'current_mode_update', 'usage_update', 'plan'])

type ToolUpdate = Extract<SessionNotification['update'], { sessionUpdate: 'tool_call' | 'tool_call_update' }>

/** 合并一次工具通知：输出可能被运行时截断，截断标记与完整长度放在 _meta 里 */
export function mergeToolCall(prev: ViewToolCall | undefined, u: ToolUpdate, meta: Record<string, unknown> | undefined): ViewToolCall {
  const base: ViewToolCall = prev ?? { id: u.toolCallId, title: u.title ?? u.toolCallId, status: 'pending' }
  const updateMeta = u._meta && typeof u._meta === 'object' ? u._meta as Record<string, unknown> : undefined
  const parentToolCallId = typeof updateMeta?.parentToolCallId === 'string' ? updateMeta.parentToolCallId : base.parentToolCallId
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
          outputLength: typeof meta?.outputLength === 'number' ? meta.outputLength : meta?.outputTruncated === true ? base.outputLength : codePointLength(output),
        }
  return {
    ...base,
    title: u.title ?? base.title,
    name: u.name ?? base.name,
    ...(parentToolCallId ? { parentToolCallId } : {}),
    ...(Array.isArray(updateMeta?.searchSources) ? { searchSources: updateMeta.searchSources } : {}),
    kind: u.kind ?? base.kind,
    status: u.status ?? base.status,
    input: u.rawInput ?? base.input,
    output: output ?? base.output,
    ...truncation,
  }
}

function mergeFileChanges(previous: SessionFileChange[], changes: SessionFileChange[]): SessionFileChange[] {
  const key = (file: SessionFileChange) => {
    const path = file.path.replaceAll('\\', '/')
    return /^[a-z]:\//i.test(path) || path.startsWith('//') ? path.toLowerCase() : file.path
  }
  const files = new Map(previous.map(file => [key(file), file]))
  for (const file of changes) files.set(key(file), file)
  return [...files.values()]
}

/** session/update 对单个会话 view 的影响；没有 view 时调用方不用调这个函数 */
export function applyUpdate(view: SessionView, notification: SessionNotification, ids: TranscriptIds = defaultIds): SessionView {
  const meta = notification._meta
  const messageId = typeof meta?.messageId === 'string' ? meta.messageId : undefined
  const previous = messageId ? view.messages.find(m => m.id === messageId) : undefined
  // 旧运行时仍可能回显标准用户分片；完整快照已经包含整条输入，确认不能再追加它。
  if (notification.update.sessionUpdate === 'user_message_chunk' && previous?.lastUpdate?.updateIndex === Number.MAX_SAFE_INTEGER) return view
  const position = typeof meta?.eventSeq === 'number' && Number.isSafeInteger(meta.eventSeq) && typeof meta.updateIndex === 'number' && Number.isSafeInteger(meta.updateIndex)
    ? { eventSeq: meta.eventSeq, updateIndex: meta.updateIndex } : undefined
  const content = !PASSIVE_UPDATES.has(notification.update.sessionUpdate)
  if (content && position && covered(previous?.lastUpdate, position)) return view
  let next = reduceUpdate(view, notification, ids)
  if (messageId && typeof meta?.turnId === 'string' && next.newerCursor === null) next = { ...next, messages: next.messages.map(message => message.id === messageId ? { ...message, turnId: meta.turnId as string } : message) }
  if (!content || !position || !messageId || next.newerCursor !== null) return next
  return { ...next, messages: next.messages.map(m => m.id === messageId ? { ...m, lastUpdate: position } : m) }
}

function reduceUpdate(view: SessionView, notification: SessionNotification, ids: TranscriptIds): SessionView {
  const { update: u, _meta } = notification
  let v = view
  const filesSeq = typeof _meta?.eventSeq === 'number' ? _meta.eventSeq : v.filesSeq
  const currentFiles = (filesSeq ?? -1) >= (v.filesSeq ?? -1)
  if (Array.isArray(_meta?.files) && currentFiles) v = { ...v, files: _meta.files as unknown as SessionFileChange[], filesSeq }
  const fileChanges = Array.isArray(_meta?.fileChanges) ? _meta.fileChanges as unknown as SessionFileChange[] : undefined
  if (fileChanges?.length && currentFiles) v = { ...v, files: mergeFileChanges(v.files, fileChanges), filesSeq }
  if (v.newerCursor !== null && !PASSIVE_UPDATES.has(u.sessionUpdate)) return v.newMessages ? v : { ...v, newMessages: true }
  const messageId = typeof _meta?.messageId === 'string' ? _meta.messageId : undefined
  const messageAt = typeof _meta?.messageAt === 'number' && Number.isFinite(_meta.messageAt) ? _meta.messageAt : undefined
  const messageStartedAt = typeof _meta?.messageStartedAt === 'number' && Number.isFinite(_meta.messageStartedAt) ? _meta.messageStartedAt : undefined
  const origin = _meta?.messageOrigin as unknown as ViewMessage['origin']
  const assistant = (fn: (m: ViewMessage) => ViewMessage) => withAssistant(v, fn, ids, messageId, messageAt, origin, messageStartedAt)
  switch (u.sessionUpdate) {
    case 'agent_message_chunk': {
      if (u.content.type === 'resource_link') {
        const fileRef = u.content._meta?.fileRef as unknown as DeviceFileRef | undefined
        const file = { type: 'file' as const, name: u.content.name, uri: u.content.uri, ...(fileRef ? { fileRef } : {}) }
        return assistant(m => ({ ...m, parts: [...m.parts, file] }))
      }
      if (u.content.type !== 'text') return v
      // 错误和历史兼容提醒借用正文 chunk 的壳，类型由更新自己的 _meta 区分。
      // 必须先认出来：一旦走 appendText 就会被并进正文，再也分不出来
      const { reason, rawError, historyNotice } = u._meta as Record<string, unknown> | undefined ?? {}
      if (historyNotice === true) {
        const text = u.content.text
        if (!text.trim()) return v
        return assistant(m => m.parts.some(part => part.type === 'history_notice' && part.text === text)
          ? m : { ...m, parts: [...m.parts, { type: 'history_notice', text }] })
      }
      if (typeof reason === 'string' && reason) {
        const detail = typeof rawError === 'string' && rawError.trim() ? { rawError } : {}
        return assistant((m) => ({ ...m, parts: [...m.parts, { type: 'error' as const, reason, ...detail }] }))
      }
      const text = u.content.text
      return assistant((m) => appendText(m, 'text', text))
    }
    case 'agent_thought_chunk': {
      if (u.content.type !== 'text') return v
      const text = u.content.text
      return assistant((m) => appendText(m, 'thought', text))
    }
    case 'user_message_chunk': {
      // 标准 ACP 分片的兼容路径；MonkeyAI 的用户输入通过 applyMessage 整条更新。
      const index = messageId ? v.messages.findIndex((m) => m.role === 'user' && m.id === messageId) : -1
      const existing = v.messages[index]
      const nodes = canvasNodeParts(_meta?.messageCanvasNodes)
      const message: ViewMessage = existing ?? { id: messageId ?? ids.nextId('u'), role: 'user', at: messageAt ?? ids.now(), parts: nodes, ...(origin ? { origin } : {}) }
      const withNodes = existing && nodes.length && !existing.parts.some(part => part.type === 'canvas_node')
        ? { ...message, parts: [...nodes, ...message.parts] } : message
      const put = (next: ViewMessage): SessionView => ({ ...v, messages: index < 0 ? [...v.messages, next] : v.messages.map((m, i) => i === index ? next : m) })
      if (u.content.type === 'text') {
        return put(appendText(withNodes, 'text', u.content.text))
      }
      if (u.content.type === 'resource_link') {
        const fileRef = u.content._meta?.fileRef as unknown as DeviceFileRef | undefined
        const file = { type: 'file' as const, name: u.content.name, uri: u.content.uri, ...(fileRef ? { fileRef } : {}) }
        return put({ ...withNodes, parts: [...withNodes.parts, file] })
      }
      return v
    }
    case 'tool_call':
    case 'tool_call_update': {
      const next = mergeToolCall(v.toolCalls[u.toolCallId], u, _meta as Record<string, unknown> | undefined)
      const attached = v.messages.some((m) => m.parts.some((part) => part.type === 'tool_call' && part.toolCallId === next.id))
      const base = { ...v, toolCalls: { ...v.toolCalls, [next.id]: next } }
      const result = attached ? base : withAssistant(base, (m) => ({ ...m, parts: [...m.parts, { type: 'tool_call', toolCallId: next.id }] }), ids, messageId, messageAt, origin, messageStartedAt)
      if (Array.isArray(_meta?.messageFiles) && messageId) {
        return { ...result, messages: result.messages.map(message => message.id === messageId ? { ...message, files: _meta.messageFiles as unknown as SessionFileChange[] } : message) }
      }
      const changes = fileChanges?.filter(file => file.messageId === messageId)
      return changes?.length
        ? { ...result, messages: result.messages.map(message => message.id === messageId ? { ...message, files: mergeFileChanges(message.files ?? [], changes) } : message) }
        : result
    }
    case 'compaction_update': {
      // 开始提示是临时占位；同一会话的压缩串行执行，结果替换最近的占位。
      const meta = (u._meta ?? {}) as Record<string, unknown>
      const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
      const status: CompactionPart['status'] = u.status === 'starting' || u.status === 'in_progress' ? 'in_progress'
        : u.status === 'interrupted' ? 'cancelled'
        : u.status === 'failed' || u.status === 'cancelled' || u.status === 'skipped' ? u.status : undefined
      const part: CompactionPart = {
        type: 'compaction',
        kind: typeof meta.kind === 'string' && meta.kind ? meta.kind : 'auto',
        ...(status ? { status } : {
          ...(count(meta.tokensSaved) !== undefined ? { tokensSaved: count(meta.tokensSaved) } : {}),
          ...(count(meta.beforeTokens) !== undefined ? { beforeTokens: count(meta.beforeTokens) } : {}),
          ...(count(meta.afterTokens) !== undefined ? { afterTokens: count(meta.afterTokens) } : {}),
          ...(count(meta.triggerTokens) !== undefined ? { triggerTokens: count(meta.triggerTokens) } : {}),
          ...(count(meta.targetTokens) !== undefined ? { targetTokens: count(meta.targetTokens) } : {}),
          ...(typeof meta.targetReached === 'boolean' ? { targetReached: meta.targetReached } : {}),
        }),
      }
      const pending = v.messages.flatMap((message, messageIndex) => message.parts.flatMap((previous, partIndex) =>
        previous.type === 'compaction' && previous.status === 'in_progress' ? [{ messageIndex, partIndex }] : [],
      )).at(-1)
      if (pending) return {
        ...v,
        messages: v.messages.map((message, index) => index === pending.messageIndex ? {
          ...message,
          parts: message.parts.map((previous, partIndex) => partIndex === pending.partIndex ? part : previous),
        } : message),
      }
      return assistant((m) => ({ ...m, parts: [...m.parts, part] }))
    }
    case 'plan':
      return { ...v, plan: u.entries }
    case 'usage_update':
      return { ...v, context: { used: u.used, size: u.size } }
    case 'session_info_update':
      return typeof u.title === 'string' ? { ...v, title: u.title } : v
    case 'current_mode_update': {
      const revision = _meta?.configurationRevision
      if (typeof revision === 'number' && revision < (v.configurationRevision ?? 0)) return v
      return { ...v, mode: u.currentModeId, ...(typeof revision === 'number' ? { configurationRevision: revision } : {}) }
    }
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

/**
 * 工具执行的进度快照：原地替换，不追加。sequence 只在单轮内单调，
 * 迟到的旧快照直接丢弃；停留在历史区间时不显示当前进度。
 */
export function applyToolProgress(view: SessionView, notification: SessionToolProgressNotification): SessionView {
  if (view.newerCursor !== null) return view
  if (view.toolProgress && notification.sequence <= view.toolProgress.sequence) return view
  return { ...view, toolProgress: { summary: notification.summary, sequence: notification.sequence } }
}

/** 一批工具的小结：补挂到已经收到的工具卡上；工具卡还没到就忽略，历史页会带着小结一起回来。 */
export function applyToolSummary(view: SessionView, notification: SessionToolSummaryNotification): SessionView {
  const { summary, toolCallIds } = notification
  const hit = toolCallIds.filter(id => view.toolCalls[id] && view.toolCalls[id].summary !== summary)
  if (!hit.length) return view
  return {
    ...view,
    toolCalls: { ...view.toolCalls, ...Object.fromEntries(hit.map(id => [id, { ...view.toolCalls[id], summary }])) },
  }
}

/** 运行时的会话状态通知：更新元信息、队列和消息来源状态。 */
export function applyState(view: SessionView, notification: SessionStateNotification): SessionView {
  const { state, queue, eventSeq, messageOrigins, messageTimings } = notification
  const currentConfig = (state.configurationRevision ?? view.configurationRevision ?? 0) >= (view.configurationRevision ?? 0)
  return {
    ...view,
    ...(messageOrigins?.length || messageTimings?.length ? { messages: view.messages.map(message => {
      const update = messageOrigins?.find(item => item.id === message.id)
      const origin = update && eventSeq >= (message.originSeq ?? -1) ? { origin: update.origin, originSeq: eventSeq } : null
      // 用时只在轮次收尾时给一次，没有先后之争，直接覆盖
      const timing = messageTimings?.find(item => item.id === message.id)
      return origin || timing ? { ...message, ...origin, ...(timing ? { startedAt: timing.startedAt, endedAt: timing.endedAt, ...(timing.forkBlocked ? { forkBlocked: true } : {}), ...(timing.forkable ? { forkable: true } : {}), ...(timing.searchSources ? { searchSources: timing.searchSources } : {}) } : {}) } : message
    }) } : {}),
    ...(queue && eventSeq >= (view.queueSeq ?? -1) ? { queue, queueSeq: eventSeq, queueError: undefined } : {}),
    ...(Object.hasOwn(state, 'goal') ? { goal: latestGoal(view.goal, state.goal ?? null) } : {}),
    ...(state.goalModeAvailable !== undefined ? { goalModeAvailable: state.goalModeAvailable } : {}),
    ...(state.status ? { status: state.status } : {}),
    ...(Object.hasOwn(state, 'executionId') ? { executionId: state.executionId } : {}),
    // 轮次结束就收掉进度条：它只描述正在执行的这一批工具
    ...(state.status && state.status !== 'running' ? { toolProgress: undefined } : {}),
    ...(state.title === undefined ? {} : { title: state.title }),
    ...(currentConfig && state.model ? { model: state.model } : {}),
    ...(currentConfig && state.modelSwitches ? { modelSwitches: state.modelSwitches } : {}),
    ...(currentConfig && Object.hasOwn(state, 'mediaImageModelId') ? { mediaImageModelId: state.mediaImageModelId } : {}),
    ...(currentConfig && Object.hasOwn(state, 'mediaVideoModelId') ? { mediaVideoModelId: state.mediaVideoModelId } : {}),
    ...(currentConfig && Object.hasOwn(state, 'expertId') ? { expertId: state.expertId } : {}),
    ...(currentConfig && Object.hasOwn(state, 'pendingExpertSwitch') ? { pendingExpertSwitch: Boolean(state.pendingExpertSwitch) } : {}),
    ...(currentConfig && state.capabilities ? { design: designFromPayload(state.capabilities.design, view.id) ?? view.design } : {}),
    ...(currentConfig && Object.hasOwn(state, 'thinking') ? { thinking: state.thinking ?? null } : {}),
    ...(currentConfig && state.mode ? { mode: state.mode } : {}),
    ...(currentConfig && state.configurationRevision !== undefined ? { configurationRevision: state.configurationRevision } : {}),
    ...(currentConfig && state.context ? { context: { used: state.context.used, size: state.context.window } } : {}),
    ...(state.files && eventSeq >= (view.filesSeq ?? -1) ? { files: state.files, filesSeq: eventSeq } : {}),
    ...(state.plan ? { plan: state.plan as PlanEntry[] } : {}),
    ...(state.tasks ? { tasks: state.tasks, tasksDeferred: undefined }
      : notification.stateDeferred?.includes('tasks') || (view.tasksDeferred && notification.taskSummary)
        ? { tasksDeferred: notification.taskSummary ?? {} } : {}),
    ...(state.taskSubjects && eventSeq >= (view.taskSubjectsSeq ?? -1) ? { taskSubjects: state.taskSubjects, taskSubjectsSeq: eventSeq } : {}),
    ...(state.parent ? { parent: state.parent } : {}),
    ...(state.agent ? { agent: state.agent } : {}),
    // 错误和「是否已在转录里」同生同灭：只更一个会让旧标记挂在新错误上
    ...(state.lastError !== undefined || state.status === 'running' ? { error: state.lastError, errorInTranscript: state.lastErrorInTranscript } : {}),
  }
}

export function summaryFromState(notification: SessionStateNotification): Partial<SessionSummary> | null {
  const { state } = notification
  const counts = state.tasks && notification.taskSummary?.processesRunning === undefined ? runningTaskCounts(state.tasks) : undefined
  const agentsRunning = notification.taskSummary?.agentsRunning ?? (counts && counts.agent > 0)
  const processesRunning = notification.taskSummary?.processesRunning ?? (counts && counts.process > 0)
  const taskChange = Boolean(state.tasks || notification.taskSummary || notification.stateDeferred?.includes('tasks'))
  // readAt 也算值得合并的字段：已读通知只带它，不然整条摘要会被当成无关内容丢掉。
  const card = state.card
  if (!state.status && state.cwd === undefined && state.title === undefined && state.updatedAt === undefined && state.readAt === undefined && state.pinned === undefined && state.archivedAt === undefined && !state.parent && !taskChange && !Object.hasOwn(state, 'expertId') && !Object.hasOwn(state, 'goal') && notification.goalSummary === undefined && !Object.hasOwn(state, 'card')) return null
  const design = designFromPayload(state.capabilities?.design, notification.sessionId)
  return {
    ...(notification.goalSummary !== undefined ? { goalSummary: notification.goalSummary } : Object.hasOwn(state, 'goal') ? { goalSummary: summarizeGoal(state.goal) } : {}),
    ...(Object.hasOwn(state, 'expertId') ? { expertId: state.expertId, configurationRevision: state.configurationRevision } : {}),
    ...(state.cwd === undefined ? {} : { cwd: state.cwd }),
    ...(state.scheduledSession ? { scheduledSession: true } : {}),
    ...(state.projectId === undefined ? {} : { projectId: state.projectId || undefined }),
    ...(state.isDefaultWorkspace === undefined ? {} : { isDefaultWorkspace: state.isDefaultWorkspace }),
    ...(state.createdAt === undefined ? {} : { createdAt: state.createdAt }),
    ...(design ? { design } : {}),
    ...(state.status ? { status: state.status } : {}),
    ...(agentsRunning === undefined ? {} : { agentsRunning }),
    // 旧端只报告子代理。任务已变时清除上次从详情推断的命令状态。
    ...(taskChange ? { processesRunning } : {}),
    ...(state.parent ? { parent: state.parent } : {}),
    ...(state.agent ? { agent: state.agent } : {}),
    ...(state.title === undefined ? {} : { title: state.title, titleSource: state.titleSource }),
    ...(state.updatedAt === undefined ? {} : { updatedAt: state.updatedAt }),
    ...(state.readAt === undefined ? {} : { readAt: state.readAt ?? undefined }),
    // 取消置顶/归档在通知里是 false / null；摘要里统一用 undefined
    ...(state.pinned === undefined ? {} : { pinned: state.pinned || undefined }),
    ...(state.archivedAt === undefined ? {} : { archivedAt: state.archivedAt ?? undefined }),
    ...(Object.hasOwn(state, 'card') ? { card } : {}),
  }
}

export function applyDelivery(view: SessionView, notification: SessionDeliveryNotification): SessionView {
  return { ...view, deliveries: mergeDeliveries(view.deliveries, [notification.delivery]), messages: view.messages.map(message => message.id === notification.delivery.messageId && !message.turnId ? { ...message, turnId: notification.delivery.turnId } : message) }
}

export type BufferedEvent = { type: 'delivery'; value: SessionDeliveryNotification; seq: number } | { type: 'update'; value: SessionNotification; seq: number } | { type: 'state'; value: SessionStateNotification; seq: number } | { type: 'message'; value: SessionMessageNotification; seq: number }

/**
 * 历史页加载期间到达的实时事件：序号不大于页面事件序号的已经包含在页面里，丢掉；
 * 其余按到达顺序回放。同一个引擎事件可能拆成多条更新并共用一个序号，所以只按边界比较，不去重。
 */
export function replayable(events: BufferedEvent[], pageEventSeq: number): BufferedEvent[] {
  return events.filter((event) => event.seq > pageEventSeq)
}

const sliceFrom = (messages: ViewMessage[], id: string | undefined) => {
  const index = id ? messages.findIndex((m) => m.id === id) : -1
  return index >= 0 ? messages.slice(index) : messages
}
const sliceBefore = (messages: ViewMessage[], id: string | undefined) => {
  const index = id ? messages.findIndex((m) => m.id === id) : -1
  return index >= 0 ? messages.slice(0, index) : messages
}

/**
 * 一页历史落进 view。latest/jump 替换整段区间；older/newer 拼在两端，超过上限时从另一端整页丢弃；
 * refresh 用最新页刷新尾部：从第一条重合的消息处截断，后面换成运行时的权威内容，对不上就整段替换。
 * 只有区间到最新时实时增量才直接进入 messages，其它情况下加载期间到达的正文只记"有新消息"。
 */
export function applyPage(view: SessionView, page: SessionHistoryPage, mode: HistoryLoad, buffered: BufferedEvent[], includeTasks = true): SessionView {
  const info = page.session
  const loaded: LoadedPage = { older: page.olderCursor, newer: page.newerCursor, firstId: page.messages[0]?.id }
  const known = new Set(view.messages.map((m) => m.id))
  let messages: ViewMessage[]
  let toolCalls: Record<string, ViewToolCall>
  let pages: LoadedPage[]
  let olderCursor: string | null
  let newerCursor: string | null
  const replace = () => {
    messages = page.messages
    toolCalls = page.toolCalls
    pages = [loaded]
    olderCursor = page.olderCursor
    newerCursor = page.newerCursor
  }
  if (mode === 'older') {
    messages = [...page.messages.filter((m) => !known.has(m.id)), ...view.messages]
    toolCalls = { ...page.toolCalls, ...view.toolCalls }
    pages = [loaded, ...view.pages]
    olderCursor = page.olderCursor
    newerCursor = view.newerCursor
  } else if (mode === 'newer') {
    messages = [...view.messages, ...page.messages.filter((m) => !known.has(m.id))]
    toolCalls = { ...view.toolCalls, ...page.toolCalls }
    pages = [...view.pages, loaded]
    olderCursor = view.olderCursor
    newerCursor = page.newerCursor
  } else if (mode === 'refresh') {
    const fresh = new Set(page.messages.map((m) => m.id))
    const cut = view.messages.findIndex((m) => fresh.has(m.id))
    if (cut < 0) replace()
    else {
      messages = [...view.messages.slice(0, cut), ...page.messages]
      toolCalls = { ...view.toolCalls, ...page.toolCalls }
      const cutId = view.messages[cut].id
      const kept = view.pages.filter((item) => item.firstId !== undefined && messages.slice(0, cut).some((m) => m.id === item.firstId))
      pages = [...kept, { ...loaded, firstId: page.messages[0]?.id ?? cutId }]
      olderCursor = kept.length ? view.olderCursor : page.olderCursor
      newerCursor = page.newerCursor
    }
  } else replace()
  // 区间过长时整页丢弃：往前拼丢最新的页，往后拼丢最早的页；丢掉的一端用它的边界作为新的游标
  while (pages!.length > MAX_HISTORY_PAGES) {
    if (mode === 'older') {
      const dropped = pages!.pop()!
      messages = sliceBefore(messages!, dropped.firstId)
      newerCursor = dropped.older
    } else {
      pages!.shift()
      messages = sliceFrom(messages!, pages![0].firstId)
      olderCursor = pages![0].older
    }
  }
  const atLatest = newerCursor! === null
  const currentConfig = (info.configurationRevision ?? 0) >= (view.configurationRevision ?? 0)
  const snapshots = new Map(page.messages.map(m => [m.id, m]))
  const previous = new Map(view.messages.map(m => [m.id, m]))
  return {
    ...view,
    title: info.title ?? '',
    cwd: info.cwd,
    isDefaultWorkspace: info.isDefaultWorkspace,
    projectId: info.projectId,
    model: currentConfig ? info.model : view.model,
    modelSwitches: currentConfig ? info.modelSwitches : view.modelSwitches,
    mediaImageModelId: currentConfig ? info.mediaImageModelId : view.mediaImageModelId,
    mediaVideoModelId: currentConfig ? info.mediaVideoModelId : view.mediaVideoModelId,
    expertId: currentConfig ? info.expertId : view.expertId,
    pendingExpertSwitch: currentConfig ? Boolean(info.pendingExpertSwitch) : view.pendingExpertSwitch,
    thinking: currentConfig ? info.thinking ?? null : view.thinking,
    configurationRevision: Math.max(view.configurationRevision ?? 0, info.configurationRevision ?? 0),
    mode: currentConfig ? info.mode : view.mode,
    goal: latestGoal(view.goal, info.goal ?? null),
    goalModeAvailable: info.goalModeAvailable,
    status: info.status,
    executionId: info.executionId,
    messages: messages!.map((m) => {
      const snapshot = snapshots.get(m.id)
      // 替换区间必须先安装快照基线，再由 store 重放后续事件；新打开的 view 可能只收到回复后缀。
      // 往前拼页不重放正文，才保留已有的更新版本。
      return snapshot ? snapshotMessage(previous.get(m.id), snapshot, page.eventSeq, mode !== 'older') : m
    }),
    deliveries: mergeDeliveries(view.deliveries, page.deliveries).filter(delivery => messages!.some(message => message.turnId === delivery.turnId) || atLatest && delivery.revision > page.eventSeq),
    toolCalls: toolCalls!,
    pages: pages!,
    historySeq: atLatest ? page.eventSeq : view.historySeq,
    olderCursor: olderCursor!,
    newerCursor: newerCursor!,
    // 换区间、跳转、刷新都重来一遍：进度条只属于当前这一轮。
    // 往前拼页（older）不换区间、视图仍停在最新，清了要等下一次快照（最长 2 分钟）才回来，所以留着。
    ...(mode === 'older' ? {} : { toolProgress: undefined }),
    context: currentConfig ? info.context ? { used: info.context.used, size: info.context.window } : undefined : view.context,
    plan: (info.plan ?? []) as PlanEntry[],
    // 向前翻页不回放实时事件，旧页清单不能抹掉加载期间收到的新改动。
    ...(mode === 'older' && (view.filesSeq ?? -1) > page.eventSeq ? {} : { files: info.files ?? [], filesSeq: page.eventSeq }),
    ...(includeTasks ? { tasks: info.tasks ?? [], tasksDeferred: undefined } : {}),
    ...(info.taskSubjects && page.eventSeq >= (view.taskSubjectsSeq ?? -1) ? { taskSubjects: info.taskSubjects, taskSubjectsSeq: page.eventSeq } : {}),
    parent: info.parent,
    agent: info.agent,
    // 设计状态先按会话负载给出；打开会话后向设计能力要的那份（含风格选择）不被历史刷新盖掉
    design: view.design ?? designFromPayload(info.capabilities?.design, info.id),
    designPending: view.design ? view.designPending : Boolean(info.capabilities?.design),
    error: info.lastError,
    errorInTranscript: info.lastErrorInTranscript,
    loading: null,
    historyError: undefined,
    readingPreview: undefined,
    readingSupported: view.readingSupported || page.readingPage,
    stateError: !includeTasks && view.tasksDeferred ? view.stateError : undefined,
    newMessages: !atLatest && (view.newMessages || buffered.some((event) => event.type !== 'state' || event.value.finish)),
  }
}

const summarizeGoal = (goal: SessionView['goal']): SessionSummary['goalSummary'] => goal ? { status: goal.status, is_current: goal.is_current, state_version: goal.state_version } : null

export function summaryFromPage(page: SessionHistoryPage, includeTasks = true): Partial<SessionSummary> {
  const info = page.session
  const design = designFromPayload(info.capabilities?.design, info.id)
  const counts = includeTasks ? runningTaskCounts(info.tasks ?? []) : undefined
  return {
    ...(info.card ? { card: info.card } : {}),
    goalSummary: summarizeGoal(info.goal), expertId: info.expertId, configurationRevision: info.configurationRevision,
    title: info.title ?? '', status: info.status, updatedAt: info.updatedAt,
    ...(counts ? { agentsRunning: counts.agent > 0, processesRunning: counts.process > 0 } : {}),
    ...(info.parent ? { parent: info.parent } : {}),
    ...(info.agent ? { agent: info.agent } : {}),
    ...(design ? { design } : {}),
  }
}
