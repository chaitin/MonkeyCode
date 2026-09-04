import { create } from 'zustand'
import type {
  PermissionOption,
  PlanEntry,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
  ToolCallUpdate,
} from '@agentclientprotocol/sdk'
import { connect, disconnect, methods, setHandlers } from '@/services/acp'

// 会话数据的前端投影。来源只有两个：ACP 请求的结果、ACP session/update 通知。
// 历史由运行时按消息分页物化（_monkeyai/session/messages），实时增量只拼到当前 assistant 消息尾部。

export type SessionStatus = 'created' | 'running' | 'idle' | 'interrupted' | 'error'

export interface SessionSummary {
  id: string
  cwd: string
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

export interface ViewMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  toolCalls: string[]
}

export interface PermissionAsk {
  id: string
  toolCall: ToolCallUpdate
  options: PermissionOption[]
  resolve: (r: RequestPermissionResponse) => void
}

export interface SessionView {
  id: string
  cwd: string
  title: string
  model?: string
  mode: string
  status: SessionStatus
  messages: ViewMessage[]
  toolCalls: Record<string, ViewToolCall>
  plan: PlanEntry[]
  context?: { used: number; size: number }
  ask: PermissionAsk | null
  error?: string
  hasMore: boolean
}

interface SessionsState {
  ready: boolean
  connectError: string | null
  sessions: SessionSummary[]
  views: Record<string, SessionView>
  init(): Promise<void>
  reset(): void
  refresh(): Promise<void>
  open(id: string): Promise<void>
  create(cwd: string, text: string): Promise<string>
  send(id: string, text: string): Promise<void>
  cancel(id: string): Promise<void>
  answer(id: string, optionId: string): void
  setMode(id: string, mode: string): Promise<void>
  remove(id: string): Promise<void>
}

const emptyView = (id: string, cwd: string): SessionView => ({
  id,
  cwd,
  title: '',
  mode: 'auto',
  status: 'created',
  messages: [],
  toolCalls: {},
  plan: [],
  ask: null,
  hasMore: false,
})

let seq = 0
const nextId = (p: string) => `${p}-${Date.now()}-${++seq}`

export const useSessions = create<SessionsState>((set, get) => {
  const patchView = (id: string, fn: (v: SessionView) => SessionView) =>
    set((s) => {
      const v = s.views[id]
      return v ? { views: { ...s.views, [id]: fn(v) } } : {}
    })

  /** 拿到当前正在生成的 assistant 消息，没有就补一条 */
  const withAssistant = (v: SessionView, fn: (m: ViewMessage) => ViewMessage): SessionView => {
    const last = v.messages.at(-1)
    if (last?.role === 'assistant') return { ...v, messages: [...v.messages.slice(0, -1), fn(last)] }
    return { ...v, messages: [...v.messages, fn({ id: nextId('a'), role: 'assistant', text: '', toolCalls: [] })] }
  }

  const onUpdate = ({ sessionId, update: u }: SessionNotification) => {
    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
        if (u.content.type === 'text') {
          const text = u.content.text
          patchView(sessionId, (v) => withAssistant(v, (m) => ({ ...m, text: m.text + text })))
        }
        return
      case 'user_message_chunk':
        if (u.content.type === 'text') {
          const text = u.content.text
          patchView(sessionId, (v) => ({ ...v, messages: [...v.messages, { id: nextId('u'), role: 'user', text, toolCalls: [] }] }))
        }
        return
      case 'tool_call': {
        const t: ViewToolCall = { id: u.toolCallId, title: u.title, name: u.name ?? undefined, kind: u.kind, status: u.status ?? 'in_progress', input: u.rawInput }
        patchView(sessionId, (v) =>
          withAssistant({ ...v, toolCalls: { ...v.toolCalls, [t.id]: t } }, (m) => (m.toolCalls.includes(t.id) ? m : { ...m, toolCalls: [...m.toolCalls, t.id] })),
        )
        return
      }
      case 'tool_call_update': {
        patchView(sessionId, (v) => {
          const prev = v.toolCalls[u.toolCallId] ?? { id: u.toolCallId, title: u.title ?? u.toolCallId, status: 'in_progress' as const }
          const text = u.content?.map((c) => (c.type === 'content' && c.content.type === 'text' ? c.content.text : '')).join('') || (typeof u.rawOutput === 'string' ? u.rawOutput : undefined)
          const next: ViewToolCall = { ...prev, title: u.title ?? prev.title, kind: u.kind ?? prev.kind, status: u.status ?? prev.status, output: text ?? prev.output }
          const attached = v.messages.some((m) => m.toolCalls.includes(next.id))
          const base = { ...v, toolCalls: { ...v.toolCalls, [next.id]: next } }
          return attached ? base : withAssistant(base, (m) => ({ ...m, toolCalls: [...m.toolCalls, next.id] }))
        })
        return
      }
      case 'plan':
        patchView(sessionId, (v) => ({ ...v, plan: u.entries }))
        return
      case 'usage_update':
        patchView(sessionId, (v) => ({ ...v, context: { used: u.used, size: u.size } }))
        return
      case 'session_info_update':
        if (u.title) {
          const title = u.title
          patchView(sessionId, (v) => ({ ...v, title }))
          set((s) => ({ sessions: s.sessions.map((x) => (x.id === sessionId ? { ...x, title } : x)) }))
        }
        return
      case 'current_mode_update':
        patchView(sessionId, (v) => ({ ...v, mode: u.currentModeId }))
        return
      default:
        return
    }
  }

  const onPermission = (req: RequestPermissionRequest): Promise<RequestPermissionResponse> =>
    new Promise((resolve) => {
      const ask: PermissionAsk = { id: nextId('ask'), toolCall: req.toolCall, options: req.options, resolve }
      patchView(req.sessionId, (v) => ({ ...v, ask }))
    })

  setHandlers({ onUpdate, onPermission })

  const setStatus = (id: string, status: SessionStatus) => {
    patchView(id, (v) => ({ ...v, status }))
    set((s) => ({ sessions: s.sessions.map((x) => (x.id === id ? { ...x, status, updatedAt: new Date().toISOString() } : x)) }))
  }

  return {
    ready: false,
    connectError: null,
    sessions: [],
    views: {},

    init: async () => {
      try {
        await connect()
        set({ ready: true, connectError: null })
        await get().refresh()
      } catch (err) {
        set({ ready: false, connectError: (err as Error).message })
      }
    },

    reset: () => {
      disconnect()
      set({ ready: false, connectError: null, sessions: [], views: {} })
    },

    refresh: async () => {
      const agent = await connect()
      const r = await agent.request(methods.agent.session.list, {})
      set({
        sessions: r.sessions.map((s) => ({
          id: s.sessionId,
          cwd: s.cwd,
          title: s.title ?? '',
          status: ((s._meta as { status?: SessionStatus } | null)?.status ?? 'idle') as SessionStatus,
          updatedAt: s.updatedAt ?? '',
        })),
      })
    },

    open: async (id) => {
      if (get().views[id]?.messages.length) return
      const agent = await connect()
      const page = await agent.request<{
        session: { id: string; cwd: string; title?: string; model?: string; mode: string; status: SessionStatus; context?: { used: number; window: number } }
        messages: { id: string; role: 'user' | 'assistant'; text: string; toolCalls: string[] }[]
        toolCalls: Record<string, { id: string; name: string; title: string; kind: string; status: ViewToolCall['status']; input?: unknown; output?: string }>
        hasMore: boolean
      }>('_monkeyai/session/messages', { sessionId: id, limit: 100 })
      const s = page.session
      set((st) => ({
        views: {
          ...st.views,
          [id]: {
            ...emptyView(id, s.cwd),
            ...st.views[id],
            title: s.title ?? '',
            model: s.model,
            mode: s.mode,
            status: s.status === 'running' ? 'interrupted' : s.status, // 重开时运行时会自行和解，这里不假装还在跑
            messages: page.messages,
            toolCalls: Object.fromEntries(Object.entries(page.toolCalls).map(([k, t]) => [k, { id: t.id, name: t.name, title: t.title, kind: t.kind, status: t.status, input: t.input, output: t.output }])),
            context: s.context ? { used: s.context.used, size: s.context.window } : undefined,
            hasMore: page.hasMore,
          },
        },
      }))
    },

    create: async (cwd, text) => {
      const agent = await connect()
      const r = await agent.request(methods.agent.session.new, { cwd, mcpServers: [] })
      const id = r.sessionId
      const meta = (r._meta ?? {}) as { model?: string }
      set((st) => ({
        views: { ...st.views, [id]: { ...emptyView(id, cwd), model: meta.model, mode: r.modes?.currentModeId ?? 'auto' } },
        sessions: [{ id, cwd, title: text.slice(0, 60), status: 'created', updatedAt: new Date().toISOString() }, ...st.sessions],
      }))
      void get().send(id, text)
      return id
    },

    send: async (id, text) => {
      const agent = await connect()
      patchView(id, (v) => ({
        ...v,
        title: v.title || text.replace(/\s+/g, ' ').slice(0, 60),
        error: undefined,
        messages: [...v.messages, { id: nextId('u'), role: 'user', text, toolCalls: [] }, { id: nextId('a'), role: 'assistant', text: '', toolCalls: [] }],
      }))
      setStatus(id, 'running')
      try {
        const r = await agent.request(methods.agent.session.prompt, { sessionId: id, prompt: [{ type: 'text', text }] })
        setStatus(id, r.stopReason === 'cancelled' ? 'interrupted' : 'idle')
      } catch (err) {
        patchView(id, (v) => ({ ...v, error: (err as Error).message }))
        setStatus(id, 'error')
      } finally {
        patchView(id, (v) => ({ ...v, ask: null }))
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
    },

    setMode: async (id, mode) => {
      const agent = await connect()
      await agent.request(methods.agent.session.setMode, { sessionId: id, modeId: mode })
      patchView(id, (v) => ({ ...v, mode }))
    },

    remove: async (id) => {
      const agent = await connect()
      await agent.request(methods.agent.session.delete, { sessionId: id })
      set((st) => {
        const views = { ...st.views }
        delete views[id]
        return { views, sessions: st.sessions.filter((s) => s.id !== id) }
      })
    },
  }
})
