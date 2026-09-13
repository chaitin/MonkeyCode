import { create } from 'zustand'
import type { SessionHistoryPage, SessionStateNotification, StoredMessage, ModelThinking, NewSessionOptions, SessionFileChange } from '@monkeyai/protocol'
import type { FileAttachment, SessionNotificationScope } from '@monkeyai/host-bridge'
import type { PermissionOption, PlanEntry, PromptRequest, RequestPermissionRequest, RequestPermissionResponse, SessionNotification, ToolCallUpdate } from '@agentclientprotocol/sdk'
import { connect, disconnect, methods, setHandlers, type Answer, type Question, type QuestionRequest, type QuestionResponse, type RequestCancelled } from '@/services/acp'
import { useSettings } from '@/features/settings/store'
import { errorMessage, ReportedError } from '@/shared/errors'

// 会话数据的前端投影：ACP 历史查询结果、session/update 和运行时的会话状态通知。
// 历史按消息分页读取；正文、思考、工具按事件顺序追加为 parts，只合并相邻的同类文本块。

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

export interface ViewToolCall {
  id: string
  title: string
  name?: string
  kind?: string
  status: 'pending' | 'in_progress' | 'completed' | 'failed'
  input?: unknown
  output?: string
}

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
}

interface SessionsState {
  ready: boolean
  connectError: string | null
  /** 下一次自动重连的时间戳；没有排期时为 null */
  reconnectAt: number | null
  sessions: SessionSummary[]
  views: Record<string, SessionView>
  attention: Record<string, SessionNotice>
  notifications: SessionNotice[]
  notificationScope: SessionNotificationScope | null
  takeNotifications(): SessionNotice[]
  acknowledge(id: string): void
  init(scope?: SessionNotificationScope): Promise<void>
  /** 用户手动重试：清掉退避计时，立刻重连 */
  retryConnect(): Promise<void>
  reset(): void
  refresh(): Promise<void>
  open(id: string): Promise<void>
  loadOlder(id: string): Promise<void>
  loadNewer(id: string): Promise<void>
  showLatest(id: string): Promise<void>
  create(cwd: string, text: string, options?: NewSessionOptions, attachments?: FileAttachment[]): Promise<string>
  send(id: string, text: string, attachments?: FileAttachment[]): Promise<void>
  cancel(id: string): Promise<void>
  answer(id: string, optionId: string): void
  answerQuestion(id: string, answers: Answer[]): void
  dismissQuestion(id: string): void
  setMode(id: string, mode: string): Promise<void>
  setModel(id: string, model: string, thinking?: ModelThinking | null): Promise<void>
  setThinking(id: string, thinking: ModelThinking | null): Promise<void>
  rename(id: string, title: string): Promise<void>
  remove(id: string): Promise<void>
}

const emptyView = (id: string, cwd: string): SessionView => ({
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
})

let seq = 0
const nextId = (p: string) => `${p}-${Date.now()}-${++seq}`
// 限制首次挂载的 Markdown 数量；完整历史仍通过游标向前、向后分页读取。
const HISTORY_PAGE_SIZE = 20

export const RECONNECT_BASE_MS = 1500
export const RECONNECT_MAX_MS = 30_000
/** 连续第 n 次失败后的等待：1.5s、3s、6s、12s、24s，之后封顶 30s */
export function reconnectDelay(failures: number): number {
  return Math.min(RECONNECT_BASE_MS * 2 ** Math.max(0, failures), RECONNECT_MAX_MS)
}

function appendText(message: ViewMessage, type: 'text' | 'thought', text: string): ViewMessage {
  if (!text) return message
  const last = message.parts.at(-1)
  return {
    ...message,
    parts: last?.type === type ? [...message.parts.slice(0, -1), { type, text: last.text + text }] : [...message.parts, { type, text }],
  }
}

export const useSessions = create<SessionsState>((set, get) => {
  let generation = 0
  type Buffered = { type: 'update'; value: SessionNotification; seq: number } | { type: 'state'; value: SessionStateNotification; seq: number }
  const historyBuffers = new Map<string, Buffered[]>()
  const historyLoads = new Map<string, { cursor: string | null; promise: Promise<void> }>()
  const running = new Set<string>()
  const patchView = (id: string, fn: (v: SessionView) => SessionView) =>
    set((s) => {
      const v = s.views[id]
      return v ? { views: { ...s.views, [id]: fn(v) } } : {}
    })

  const clearAttention = (id: string) => set(state => {
    const attention = { ...state.attention }
    delete attention[id]
    return { attention, notifications: state.notifications.filter(notice => notice.sessionId !== id) }
  })
  const notify = (sessionId: string, kind: SessionNotice['kind'], request?: SessionNotice['request'], requestId?: string) => {
    const notice: SessionNotice = { id: nextId('notice'), sessionId, kind, request, requestId, scope: get().notificationScope, ...(kind === 'error' ? { message: get().views[sessionId]?.error } : {}) }
    set(state => ({ attention: { ...state.attention, [sessionId]: notice }, notifications: [...state.notifications.filter(item => item.sessionId !== sessionId), notice] }))
  }
  const syncRequest = (id: string) => {
    const view = get().views[id]
    const request = view?.ask ? 'approval' : view?.question ? 'input' : undefined
    const requestId = view?.ask?.id ?? view?.question?.requestId
    if (request && get().attention[id]?.requestId !== requestId) notify(id, 'request', request, requestId)
    else if (!request && get().attention[id]?.kind === 'request') clearAttention(id)
  }
  const trackStatus = (id: string, status: SessionStatus) => {
    if (status === 'running') {
      if (!running.has(id)) { running.add(id); clearAttention(id) }
      return
    }
    if (!running.delete(id)) return
    patchView(id, view => {
      view.ask?.resolve({ outcome: { outcome: 'cancelled' } })
      view.question?.resolve({ cancelled: true })
      return { ...view, ask: null, question: null }
    })
    if (status === 'idle') notify(id, 'success')
    else if (status === 'error') notify(id, 'error')
    else clearAttention(id)
  }
  const ensureView = (id: string) => {
    if (get().views[id]) return
    const summary = get().sessions.find(session => session.id === id)
    set(state => ({ views: { ...state.views, [id]: { ...emptyView(id, summary?.cwd ?? ''), ...summary } } }))
  }

  /** 拿到当前正在生成的 assistant 消息，没有就补一条 */
  const withAssistant = (v: SessionView, fn: (m: ViewMessage) => ViewMessage, messageId?: string, at?: number): SessionView => {
    const last = v.messages.at(-1)
    if (last?.role === 'assistant' && (!messageId || last.id === messageId || last.parts.length === 0))
      return { ...v, messages: [...v.messages.slice(0, -1), fn({ ...last, id: messageId ?? last.id, at: at ?? last.at })] }
    return { ...v, messages: [...v.messages, fn({ id: messageId ?? nextId('a'), role: 'assistant', at: at ?? Date.now(), parts: [] })] }
  }

  const onUpdate = (notification: SessionNotification) => {
    const { sessionId, update: u, _meta } = notification
    historyBuffers.get(sessionId)?.push({ type: 'update', value: notification, seq: typeof _meta?.eventSeq === 'number' ? _meta.eventSeq : 0 })
    if (Array.isArray(_meta?.files)) patchView(sessionId, v => ({ ...v, files: _meta.files as unknown as SessionFileChange[] }))
    if (get().views[sessionId]?.historyCursor && !['session_info_update', 'current_mode_update', 'usage_update', 'plan'].includes(u.sessionUpdate)) {
      patchView(sessionId, (v) => ({ ...v, newMessages: true }))
      return
    }
    const messageId = typeof _meta?.messageId === 'string' ? _meta.messageId : undefined
    const messageAt = typeof _meta?.messageAt === 'number' && Number.isFinite(_meta.messageAt) ? _meta.messageAt : undefined
    const assistant = (v: SessionView, fn: (m: ViewMessage) => ViewMessage) => withAssistant(v, fn, messageId, messageAt)
    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
        if (u.content.type === 'text') {
          const text = u.content.text
          patchView(sessionId, (v) => assistant(v, (m) => appendText(m, 'text', text)))
        }
        return
      case 'agent_thought_chunk':
        if (u.content.type === 'text') {
          const text = u.content.text
          patchView(sessionId, (v) => assistant(v, (m) => appendText(m, 'thought', text)))
        }
        return
      case 'user_message_chunk':
        if (u.content.type === 'text') {
          const text = u.content.text
          patchView(sessionId, (v) => {
            const last = v.messages.at(-1)
            return last?.role === 'user' && last.id === messageId
              ? { ...v, messages: [...v.messages.slice(0, -1), appendText(last, 'text', text)] }
              : { ...v, messages: [...v.messages, { id: messageId ?? nextId('u'), role: 'user', at: messageAt ?? Date.now(), parts: [{ type: 'text', text }] }] }
          })
        }
        if (u.content.type === 'resource_link') {
          const file = { type: 'file' as const, name: u.content.name, uri: u.content.uri }
          patchView(sessionId, (v) => {
            const last = v.messages.at(-1)
            return last?.role === 'user' && last.id === messageId
              ? { ...v, messages: [...v.messages.slice(0, -1), { ...last, parts: [...last.parts, file] }] }
              : { ...v, messages: [...v.messages, { id: messageId ?? nextId('u'), role: 'user', at: messageAt ?? Date.now(), parts: [file] }] }
          })
        }
        return
      case 'tool_call':
      case 'tool_call_update': {
        patchView(sessionId, (v) => {
          const prev: ViewToolCall = v.toolCalls[u.toolCallId] ?? { id: u.toolCallId, title: u.title ?? u.toolCallId, status: 'pending' }
          const output =
            u.rawOutput !== undefined
              ? typeof u.rawOutput === 'string'
                ? u.rawOutput
                : JSON.stringify(u.rawOutput)
              : u.content?.map((c) => (c.type === 'content' && c.content.type === 'text' ? c.content.text : '')).join('')
          const next: ViewToolCall = {
            ...prev,
            title: u.title ?? prev.title,
            name: u.name ?? prev.name,
            kind: u.kind ?? prev.kind,
            status: u.status ?? prev.status,
            input: u.rawInput ?? prev.input,
            output: output ?? prev.output,
          }
          const attached = v.messages.some((m) => m.parts.some((part) => part.type === 'tool_call' && part.toolCallId === next.id))
          const base = { ...v, toolCalls: { ...v.toolCalls, [next.id]: next } }
          const result = attached ? base : assistant(base, (m) => ({ ...m, parts: [...m.parts, { type: 'tool_call', toolCallId: next.id }] }))
          return Array.isArray(_meta?.messageFiles) && messageId
            ? { ...result, messages: result.messages.map(message => message.id === messageId ? { ...message, files: _meta.messageFiles as unknown as SessionFileChange[] } : message) }
            : result
        })
        return
      }
      case 'plan':
        patchView(sessionId, (v) => ({ ...v, plan: u.entries }))
        return
      case 'usage_update':
        patchView(sessionId, (v) => ({ ...v, context: { used: u.used, size: u.size } }))
        return
      case 'session_info_update': {
        const title = u.title
        if (typeof title === 'string') patchView(sessionId, (v) => ({ ...v, title }))
        set((s) => ({
          sessions: s.sessions.map((x) =>
            x.id === sessionId
              ? {
                  ...x,
                  ...(typeof title === 'string' ? { title } : {}),
                  ...(typeof u.updatedAt === 'string' ? { updatedAt: u.updatedAt } : {}),
                }
              : x,
          ),
        }))
        return
      }
      case 'current_mode_update':
        patchView(sessionId, (v) => ({ ...v, mode: u.currentModeId }))
        return
      default:
        return
    }
  }

  const onPermission = (req: RequestPermissionRequest): Promise<RequestPermissionResponse> =>
    new Promise((resolve) => {
      ensureView(req.sessionId)
      setStatus(req.sessionId, 'running')
      get().views[req.sessionId].ask?.resolve({ outcome: { outcome: 'cancelled' } })
      const ask: PermissionAsk = { id: nextId('ask'), toolCall: req.toolCall, options: req.options, resolve }
      patchView(req.sessionId, (v) => ({ ...v, ask }))
      syncRequest(req.sessionId)
    })

  const onQuestion = (req: QuestionRequest): Promise<QuestionResponse> =>
    new Promise((resolve) => {
      ensureView(req.sessionId)
      setStatus(req.sessionId, 'running')
      get().views[req.sessionId].question?.resolve({ cancelled: true })
      const ask: QuestionAsk = { requestId: req.requestId, questions: req.questions, resolve }
      patchView(req.sessionId, (v) => ({ ...v, question: ask }))
      syncRequest(req.sessionId)
    })

  const onRequestCancelled = (info: RequestCancelled) => {
    patchView(info.sessionId, (v) => {
      if (v.question?.requestId === info.requestId) {
        v.question.resolve({ cancelled: true })
        return { ...v, question: null }
      }
      return v
    })
    syncRequest(info.sessionId)
  }

  // 重连按指数退避，连上后清零，手动重试也清零。主进程会按需重启运行时，
  // 第一次稍等一下再连，避免在它退出的瞬间打空；一直失败也不停，只是间隔越来越长。
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectFailures = 0
  const clearReconnect = () => {
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  const scheduleReconnect = () => {
    clearReconnect()
    const delay = reconnectDelay(reconnectFailures)
    set({ reconnectAt: Date.now() + delay })
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      set({ reconnectAt: null })
      void get().init()
    }, delay)
  }
  const onDisconnect = () => {
    generation++
    historyBuffers.clear()
    historyLoads.clear()
    running.clear()
    useSettings.getState().reset()
    set((st) => ({
      ready: false,
      connectError: null,
      attention: Object.fromEntries(Object.entries(st.attention).filter(([, notice]) => notice.kind !== 'request')),
      notifications: [],
      views: Object.fromEntries(
        Object.entries(st.views).map(([id, v]) => {
          v.ask?.resolve({ outcome: { outcome: 'cancelled' } })
          v.question?.resolve({ cancelled: true })
          return [id, { ...v, loadingHistory: false, configuring: false, ask: null, question: null, status: v.status === 'running' ? 'interrupted' : v.status }]
        }),
      ),
      sessions: st.sessions.map((x) => (x.status === 'running' ? { ...x, status: 'interrupted' } : x)),
    }))
    scheduleReconnect()
  }

  const onConfigChanged = () => {
    // 已经拉过配置的话就刷新一遍；没拉过的等页面自己拉
    if (useSettings.getState().config) void useSettings.getState().load()
  }

  const onSessionState = (notification: SessionStateNotification, replay = false) => {
    const { sessionId, state, finish, eventSeq } = notification
    historyBuffers.get(sessionId)?.push({ type: 'state', value: notification, seq: eventSeq })
    patchView(sessionId, (v) => ({
      ...v,
      ...(state.status ? { status: state.status } : {}),
      ...(state.title === undefined ? {} : { title: state.title }),
      ...(state.model ? { model: state.model } : {}),
      ...(Object.hasOwn(state, 'expertId') ? { expertId: state.expertId } : {}),
      ...(Object.hasOwn(state, 'thinking') ? { thinking: state.thinking ?? null } : {}),
      ...(state.mode ? { mode: state.mode } : {}),
      ...(state.context ? { context: { used: state.context.used, size: state.context.window } } : {}),
      ...(state.files ? { files: state.files } : {}),
      ...(state.lastError !== undefined || state.status === 'running' ? { error: state.lastError } : {}),
    }))
    if (state.status || state.title !== undefined || state.updatedAt !== undefined)
      set((st) => ({
        sessions: st.sessions.map((item) =>
          item.id === sessionId
            ? {
                ...item,
                ...(state.status ? { status: state.status } : {}),
                ...(state.title === undefined ? {} : { title: state.title }),
                ...(state.updatedAt === undefined ? {} : { updatedAt: state.updatedAt }),
              }
            : item,
        ),
      }))
    if (state.status && !replay) trackStatus(sessionId, state.status)
    const view = get().views[sessionId]
    if (finish && view) {
      if (view.historyCursor) patchView(sessionId, (v) => ({ ...v, newMessages: true }))
      else void loadPage(sessionId, null, [])
    }
  }

  setHandlers({ onUpdate, onSessionState, onPermission, onQuestion, onRequestCancelled, onDisconnect, onConfigChanged, onResourcesChanged: value => useSettings.getState().receiveResources(value) })

  const setStatus = (id: string, status: SessionStatus) => {
    patchView(id, (v) => ({ ...v, status }))
    set((s) => ({ sessions: s.sessions.map((x) => (x.id === id ? { ...x, status, updatedAt: new Date().toISOString() } : x)) }))
    trackStatus(id, status)
  }

  const configure = async <T>(id: string, method: string, params: unknown): Promise<T | undefined> => {
    const current = generation
    patchView(id, (v) => ({ ...v, configuring: true }))
    try {
      const agent = await connect()
      if (current !== generation) return
      const result = await agent.request<T>(method, params)
      return current === generation ? result : undefined
    } finally {
      if (current === generation) patchView(id, (v) => ({ ...v, configuring: false }))
    }
  }

  const loadPage = async (id: string, cursor: string | null, newerCursors: (string | null)[]) => {
    const current = generation
    const pending = historyLoads.get(id)
    if (pending) {
      await pending.promise
      if (current === generation && get().views[id] && pending.cursor !== cursor) await loadPage(id, cursor, newerCursors)
      return
    }
    const loading = { cursor, promise: Promise.resolve() }
    historyLoads.set(id, loading)
    set((st) => ({
      views: { ...st.views, [id]: { ...(st.views[id] ?? emptyView(id, st.sessions.find((s) => s.id === id)?.cwd ?? '')), loadingHistory: true, historyError: undefined } },
    }))
    const buffered: Buffered[] = []
    historyBuffers.set(id, buffered)
    loading.promise = (async () => {
      try {
        const agent = await connect()
        const page = await agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: id, limit: HISTORY_PAGE_SIZE, ...(cursor ? { cursor } : {}) })
        if (current !== generation || !get().views[id]) return
        const info = page.session
        patchView(id, (v) => ({
          ...v,
          title: info.title ?? '',
          cwd: info.cwd,
          isDefaultWorkspace: info.isDefaultWorkspace,
          projectId: info.projectId,
          model: info.model,
          expertId: info.expertId,
          thinking: info.thinking ?? null,
          mode: info.mode,
          status: info.status,
          messages: page.messages,
          toolCalls: page.toolCalls,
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
          newMessages: Boolean(cursor && (v.newMessages || buffered.some((event) => event.type === 'update' || event.value.finish))),
        }))
        set((st) => ({ sessions: st.sessions.map((item) => (item.id === id ? { ...item, title: info.title ?? '', status: info.status, updatedAt: info.updatedAt } : item)) }))
        historyBuffers.delete(id)
        historyLoads.delete(id)
        for (const event of buffered)
          if (event.seq > page.eventSeq) {
            if (event.type === 'update') onUpdate(event.value)
            else onSessionState(event.value, true)
          }
      } catch (error) {
        if (current === generation) patchView(id, (v) => ({ ...v, loadingHistory: false, historyError: (error as Error).message }))
      } finally {
        if (historyBuffers.get(id) === buffered) historyBuffers.delete(id)
        if (historyLoads.get(id) === loading) historyLoads.delete(id)
      }
    })()
    await loading.promise
  }

  return {
    ready: false,
    connectError: null,
    reconnectAt: null,
    sessions: [],
    views: {},
    attention: {},
    notifications: [],
    notificationScope: null,
    takeNotifications: () => {
      const notifications = get().notifications
      if (notifications.length) set({ notifications: [] })
      return notifications
    },
    acknowledge: id => { if (get().attention[id]?.kind !== 'request') clearAttention(id) },

    init: async (scope) => {
      if (scope) set({ notificationScope: scope })
      const current = generation
      try {
        await connect()
        if (current !== generation) return
        reconnectFailures = 0
        set({ ready: true, connectError: null, reconnectAt: null })
        await get().refresh()
      } catch (err) {
        if (current !== generation) return
        // 宿主在运行时反复崩溃后会以 runtime_failed 拒绝连接并在约一分钟后恢复，照常按退避重试即可
        set({ ready: false, connectError: errorMessage(err) })
        reconnectFailures++
        scheduleReconnect()
      }
    },

    retryConnect: async () => {
      clearReconnect()
      reconnectFailures = 0
      set({ reconnectAt: null })
      await get().init()
    },

    reset: () => {
      generation++
      historyBuffers.clear()
      historyLoads.clear()
      running.clear()
      useSettings.getState().reset()
      clearReconnect()
      reconnectFailures = 0
      disconnect()
      set({ ready: false, connectError: null, reconnectAt: null, sessions: [], views: {}, attention: {}, notifications: [], notificationScope: null })
    },

    refresh: async () => {
      const current = generation
      const agent = await connect()
      if (current !== generation) return
      const r = await agent.request(methods.agent.session.list, {})
      if (current !== generation) return
      set({
        sessions: r.sessions.map((s) => ({
          id: s.sessionId,
          projectId: typeof s._meta?.projectId === 'string' ? s._meta.projectId : undefined,
          cwd: s.cwd,
          isDefaultWorkspace: s._meta?.isDefaultWorkspace === true,
          title: s.title ?? '',
          status: ((s._meta as { status?: SessionStatus } | null)?.status ?? 'idle') as SessionStatus,
          updatedAt: s.updatedAt ?? '',
        })),
      })
      for (const session of get().sessions) if (session.status === 'running') running.add(session.id)
    },

    open: async (id) => {
      const view = get().views[id]
      await loadPage(id, view?.historyCursor ?? null, view?.newerCursors ?? [])
    },
    loadOlder: async (id) => {
      const view = get().views[id]
      if (view?.nextCursor) await loadPage(id, view.nextCursor, [...view.newerCursors, view.historyCursor])
    },
    loadNewer: async (id) => {
      const view = get().views[id]
      if (view?.newerCursors.length) await loadPage(id, view.newerCursors.at(-1) ?? null, view.newerCursors.slice(0, -1))
    },
    showLatest: (id) => loadPage(id, null, []),

    create: async (cwd, text, options = {}, attachments = []) => {
      const current = generation
      const agent = await connect()
      if (current !== generation) throw new Error('Account changed')
      const r = await agent.request(methods.agent.session.new, { cwd, mcpServers: [], _meta: { ...options } })
      if (current !== generation) throw new Error('Account changed')
      const id = r.sessionId
      const meta = (r._meta ?? {}) as { cwd?: string; isDefaultWorkspace?: boolean; model?: string; expertId?: string; thinking?: ModelThinking | null; projectId?: string }
      const workspace = meta.cwd ?? cwd
      set((st) => ({
        views: {
          ...st.views,
          [id]: {
            ...emptyView(id, workspace),
            isDefaultWorkspace: meta.isDefaultWorkspace,
            projectId: meta.projectId,
            model: meta.model,
            expertId: meta.expertId,
            thinking: meta.thinking ?? null,
            mode: r.modes?.currentModeId ?? 'auto',
          },
        },
        sessions: [
          {
            id,
            cwd: workspace,
            isDefaultWorkspace: meta.isDefaultWorkspace,
            projectId: meta.projectId,
            title: (text || attachments[0]?.name || '').slice(0, 60),
            status: 'created',
            updatedAt: new Date().toISOString(),
          },
          ...st.sessions,
        ],
      }))
      void get()
        .send(id, text, attachments)
        .catch(() => {})
      return id
    },

    send: async (id, text, attachments = []) => {
      const current = generation
      if (get().views[id]?.historyCursor || get().views[id]?.loadingHistory) await loadPage(id, null, [])
      if (current !== generation) throw new Error('Account changed')
      if (!get().views[id]) throw new Error('Session not found')
      if (get().views[id].historyError) throw new Error(get().views[id].historyError)
      const agent = await connect()
      if (current !== generation) throw new Error('Account changed')
      if (!get().views[id]) throw new Error('Session not found')
      const at = Date.now()
      patchView(id, (v) => ({
        ...v,
        title: v.title || (text || attachments[0]?.name || '').replace(/\s+/g, ' ').slice(0, 60),
        error: undefined,
        messages: [
          ...v.messages,
          {
            id: nextId('u'),
            role: 'user',
            at,
            parts: [...(text ? [{ type: 'text' as const, text }] : []), ...attachments.map((file) => ({ type: 'file' as const, uri: file.uri, name: file.name }))],
          },
          { id: nextId('a'), role: 'assistant', at, parts: [] },
        ],
      }))
      setStatus(id, 'running')
      let promptError: string | undefined
      try {
        const request: PromptRequest = {
          sessionId: id,
          prompt: [...(text ? [{ type: 'text' as const, text }] : []), ...attachments.map((file) => ({ type: 'resource_link' as const, uri: file.uri, name: file.name }))],
        }
        const r = await agent.request(methods.agent.session.prompt, request)
        if (current !== generation) return
        setStatus(id, r.stopReason === 'cancelled' ? 'interrupted' : 'idle')
      } catch (err) {
        if (current !== generation) return
        promptError = errorMessage(err)
        patchView(id, (v) => ({ ...v, error: promptError }))
        setStatus(id, 'error')
      } finally {
        if (current === generation)
          patchView(id, (v) => {
            v.question?.resolve({ cancelled: true })
            return { ...v, ask: null, question: null }
          })
      }
      if (get().views[id] && !get().views[id].historyCursor) await loadPage(id, null, [])
      if (current === generation && promptError) {
        patchView(id, (v) => ({ ...v, error: promptError }))
        throw new ReportedError(promptError)
      }
    },

    cancel: async (id) => {
      const agent = await connect()
      await agent.notify(methods.agent.session.cancel, { sessionId: id })
    },

    answer: (id, optionId) => {
      const ask = get().views[id]?.ask
      if (!ask) return
      ask.resolve({ outcome: { outcome: 'selected', optionId } })
      patchView(id, (v) => ({ ...v, ask: null }))
      syncRequest(id)
    },

    answerQuestion: (id, answers) => {
      const q = get().views[id]?.question
      if (!q) return
      q.resolve({ answers })
      patchView(id, (v) => ({ ...v, question: null }))
      syncRequest(id)
    },

    dismissQuestion: (id) => {
      const q = get().views[id]?.question
      if (!q) return
      q.resolve({ cancelled: true })
      patchView(id, (v) => ({ ...v, question: null }))
      syncRequest(id)
    },

    setMode: async (id, mode) => {
      const result = await configure(id, methods.agent.session.setMode, { sessionId: id, modeId: mode })
      if (result) patchView(id, (v) => ({ ...v, mode }))
    },

    setModel: async (id, model, thinking) => {
      const r = await configure<{ model: string; thinking: ModelThinking | null; contextWindow: number | null }>(id, '_monkeyai/session/model/set', {
        sessionId: id,
        model,
        ...(thinking === undefined ? {} : { thinking }),
      })
      if (!r) return
      patchView(id, (v) => ({ ...v, model: r.model, thinking: r.thinking, context: r.contextWindow ? { used: v.context?.used ?? 0, size: r.contextWindow } : v.context }))
    },

    setThinking: async (id, thinking) => {
      const r = await configure<{ thinking: ModelThinking | null }>(id, '_monkeyai/session/thinking/set', { sessionId: id, thinking })
      if (r) patchView(id, (v) => ({ ...v, thinking: r.thinking }))
    },

    rename: async (id, title) => {
      const agent = await connect()
      const r = await agent.request<{ title: string }>('_monkeyai/session/rename', { sessionId: id, title })
      patchView(id, (v) => ({ ...v, title: r.title }))
      set((st) => ({ sessions: st.sessions.map((x) => (x.id === id ? { ...x, title: r.title } : x)) }))
    },

    remove: async (id) => {
      const agent = await connect()
      await agent.request(methods.agent.session.delete, { sessionId: id })
      running.delete(id)
      clearAttention(id)
      set((st) => {
        const views = { ...st.views }
        delete views[id]
        return { views, sessions: st.sessions.filter((s) => s.id !== id) }
      })
    },
  }
})
