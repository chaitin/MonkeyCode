import {
  PROTOCOL_VERSION,
  RequestError,
  agent,
  methods,
  type AgentApp,
  type AgentContext,
  type ContentBlock,
  type NewSessionResponse,
  type PermissionOption,
  type PromptResponse,
  type SessionModeState,
  type SessionUpdate,
  type StopReason,
  type ToolKind,
} from '@agentclientprotocol/sdk'
import type { Engine, EngineEvent, EnginePermissionRequest, EngineTurnStopped, PermissionMode } from './engines/types.ts'
import { SessionStore, type StoredMessage, type StoredSession, type StoredToolCall } from './store/sessions.ts'

// MonkeyAI 运行时：对客户端讲 ACP，对内驱动 Engine。
// 每个会话在这里有一份投影（消息、工具调用、状态），是 UI 看到的唯一权威；引擎只负责执行。

const RUNTIME_VERSION = '0.1.0'

const MODES: SessionModeState['availableModes'] = [
  { id: 'auto', name: '自动', description: '普通操作自动放行，越界和危险操作询问' },
  { id: 'default', name: '逐项审批', description: '每个有副作用的操作都询问' },
  { id: 'plan', name: '只读', description: '只读分析，拒绝所有写操作' },
  { id: 'bypassPermissions', name: '免审批', description: '跳过所有检查，谨慎使用' },
]

const PERMISSION_OPTIONS: PermissionOption[] = [
  { optionId: 'allow', kind: 'allow_once', name: '允许一次' },
  { optionId: 'allow_always', kind: 'allow_always', name: '总是允许' },
  { optionId: 'reject', kind: 'reject_once', name: '拒绝' },
]

interface ActiveTurn {
  cx: AgentContext
  resolve: (r: PromptResponse) => void
  reject: (e: Error) => void
  /** 当前正在流式生成的 assistant 消息 */
  message: StoredMessage
  /** 已经推给客户端的文本长度，用于和 model_done 的全文对账 */
  streamed: string
}

interface LiveSession {
  stored: StoredSession
  /** 引擎里是否有活动实例（destroy 后为 false，resume 后为 true） */
  engineActive: boolean
  turn: ActiveTurn | null
  /** 没有活动 prompt 时（后台通知轮）用来推通知的连接 */
  lastCx: AgentContext | null
}

export interface RuntimeOptions {
  engine: Engine
  profileDir: string
  log?: (line: string) => void
}

export class Runtime {
  readonly app: AgentApp
  private engine: Engine
  private store: SessionStore
  private sessions = new Map<string, LiveSession>()
  private clients = new Set<AgentContext>()
  private log: (line: string) => void
  private engineStarted: Promise<void> | null = null

  constructor(opts: RuntimeOptions) {
    this.engine = opts.engine
    this.store = new SessionStore(opts.profileDir)
    this.log = opts.log ?? (() => {})
    this.app = this.buildApp()
    this.bindEngine()
  }

  // ---------- 引擎生命周期 ----------

  private ensureEngine(): Promise<void> {
    if (!this.engineStarted) {
      this.engineStarted = this.engine.start().then((info) => {
        this.log(`engine ready: ${info.name} ${info.version} protocol ${info.protocolVersion}`)
      })
      this.engineStarted.catch(() => {
        this.engineStarted = null
      })
    }
    return this.engineStarted
  }

  private bindEngine(): void {
    this.engine.on('event', (ev) => this.onEngineEvent(ev))
    this.engine.on('permission', (req) => void this.onPermission(req))
    this.engine.on('question', (req) => {
      // 选择题对话框第一版不渲染：告诉引擎用户没有作答，模型会改用文字提问
      this.log(`question/request ${req.requestId} auto-cancelled`)
      void this.engine.respondQuestion(req.requestId, [], true)
    })
    this.engine.on('turnStarted', ({ sessionId }) => {
      const s = this.sessions.get(sessionId)
      if (s) this.setStatus(s, 'running')
    })
    this.engine.on('turnStopped', (info) => this.onTurnStopped(info))
    this.engine.on('dropped', (count) => this.log(`engine dropped ${count} delta events`))
    this.engine.on('log', (line) => this.log(`[engine] ${line}`))
    this.engine.on('exit', (code) => {
      this.log(`engine exited (${code})`)
      this.engineStarted = null
      // 本地和解：运行中的会话标为中断，挂起的 prompt 结束
      for (const s of this.sessions.values()) {
        s.engineActive = false
        if (s.turn) {
          this.finishTurn(s, { sessionId: s.stored.id, stopReason: 'interrupted' })
        }
      }
    })
  }

  // ---------- ACP 应用 ----------

  private buildApp(): AgentApp {
    return agent({ name: 'monkeyai-runtime' })
      .onConnect((conn) => {
        this.clients.add(conn.client)
        void conn.closed.then(() => this.clients.delete(conn.client))
      })
      .onRequest(methods.agent.initialize, () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: false, embeddedContext: true },
          sessionCapabilities: { list: {}, delete: {}, close: {} },
        },
        agentInfo: { name: 'monkeyai-runtime', version: RUNTIME_VERSION },
      }))
      .onRequest(methods.agent.authenticate, () => ({}))
      .onRequest(methods.agent.session.new, async ({ params, client }) => this.newSession(params.cwd, params._meta ?? null, client))
      .onRequest(methods.agent.session.load, async ({ params, client }) => this.loadSession(params.sessionId, client))
      .onRequest(methods.agent.session.list, () => ({
        sessions: this.store.list().map((s) => ({ sessionId: s.id, cwd: s.cwd, title: s.title ?? null, updatedAt: s.updatedAt, _meta: { status: s.status } })),
      }))
      .onRequest(methods.agent.session.delete, async ({ params }) => {
        await this.closeSession(params.sessionId)
        this.store.delete(params.sessionId)
        return {}
      })
      .onRequest(methods.agent.session.close, async ({ params }) => {
        await this.closeSession(params.sessionId)
        return {}
      })
      .onRequest(methods.agent.session.setMode, async ({ params, client }) => {
        const s = this.mustSession(params.sessionId)
        await this.ensureActive(s)
        const mode = await this.engine.switchMode(s.stored.id, params.modeId as PermissionMode)
        s.stored.mode = mode
        this.store.touch(s.stored)
        await client.notify(methods.client.session.update, { sessionId: s.stored.id, update: { sessionUpdate: 'current_mode_update', currentModeId: mode } })
        return {}
      })
      .onRequest(methods.agent.session.prompt, async ({ params, client }) => this.prompt(params.sessionId, params.prompt, client))
      .onNotification(methods.agent.session.cancel, async ({ params }) => {
        const s = this.sessions.get(params.sessionId)
        if (!s?.turn) return
        await this.engine.cancel(s.stored.id)
      })
      // 扩展：按消息分页读历史投影（UI 打开会话时用）
      .onRequest('_monkeyai/session/messages', (p) => p as { sessionId: string; limit?: number; before?: string }, ({ params }) => {
        const stored = this.store.get(params.sessionId)
        if (!stored) throw RequestError.resourceNotFound(params.sessionId)
        const limit = Math.min(Math.max(params.limit ?? 50, 1), 200)
        let end = stored.messages.length
        if (params.before) {
          const idx = stored.messages.findIndex((m) => m.id === params.before)
          if (idx >= 0) end = idx
        }
        const start = Math.max(0, end - limit)
        const messages = stored.messages.slice(start, end)
        const toolIds = new Set(messages.flatMap((m) => m.toolCalls))
        return {
          session: { id: stored.id, cwd: stored.cwd, title: stored.title, model: stored.model, mode: stored.mode, status: stored.status, context: stored.context },
          messages,
          toolCalls: Object.fromEntries(Object.entries(stored.toolCalls).filter(([id]) => toolIds.has(id))),
          hasMore: start > 0,
        }
      })
      .onRequest('_monkeyai/runtime/status', (p) => p as Record<string, never>, () => ({
        engine: this.engine.info,
        sessions: [...this.sessions.values()].map((s) => ({ id: s.stored.id, status: s.stored.status, engineActive: s.engineActive })),
      }))
  }

  // ---------- 会话 ----------

  private mustSession(id: string): LiveSession {
    const s = this.sessions.get(id) ?? this.rehydrate(id)
    if (!s) throw RequestError.resourceNotFound(id)
    return s
  }

  private rehydrate(id: string): LiveSession | null {
    const stored = this.store.get(id)
    if (!stored) return null
    const live: LiveSession = { stored, engineActive: false, turn: null, lastCx: null }
    this.sessions.set(id, live)
    return live
  }

  /** 引擎里没有活动实例时（重启过、或从磁盘打开的旧会话）用 resume 接回来 */
  private async ensureActive(s: LiveSession): Promise<void> {
    await this.ensureEngine()
    if (s.engineActive) return
    const r = await this.engine.createSession({ cwd: s.stored.cwd, resume: s.stored.id, permissionMode: s.stored.mode as PermissionMode })
    s.engineActive = true
    if (r.model) s.stored.model = r.model
  }

  private modeState(mode: string): SessionModeState {
    return { currentModeId: mode, availableModes: MODES }
  }

  private async newSession(cwd: string, meta: Record<string, unknown> | null, cx: AgentContext): Promise<NewSessionResponse> {
    await this.ensureEngine()
    const mode = (typeof meta?.mode === 'string' ? meta.mode : 'auto') as PermissionMode
    const model = typeof meta?.model === 'string' ? meta.model : undefined
    const r = await this.engine.createSession({ cwd, model, permissionMode: mode })
    const now = new Date().toISOString()
    const stored = this.store.create({
      id: r.sessionId,
      cwd,
      model: r.model,
      mode,
      status: 'created',
      createdAt: now,
      updatedAt: now,
      messages: [],
      toolCalls: {},
      context: r.contextWindow ? { used: 0, window: r.contextWindow } : undefined,
    })
    this.sessions.set(stored.id, { stored, engineActive: true, turn: null, lastCx: cx })
    return { sessionId: stored.id, modes: this.modeState(mode), _meta: { model: r.model, contextWindow: r.contextWindow ?? null } }
  }

  private async loadSession(id: string, cx: AgentContext): Promise<{ modes: SessionModeState }> {
    const s = this.mustSession(id)
    s.lastCx = cx
    await this.ensureActive(s)
    // 按 ACP 约定，load 时把历史以 session/update 的形式回放给客户端
    for (const m of s.stored.messages) {
      if (m.role === 'user') {
        await cx.notify(methods.client.session.update, { sessionId: id, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: m.text } } })
        continue
      }
      for (const tid of m.toolCalls) {
        const t = s.stored.toolCalls[tid]
        if (t) await cx.notify(methods.client.session.update, { sessionId: id, update: this.toolCallUpdate(t, true) })
      }
      if (m.text) await cx.notify(methods.client.session.update, { sessionId: id, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: m.text } } })
    }
    return { modes: this.modeState(s.stored.mode) }
  }

  private async closeSession(id: string): Promise<void> {
    const s = this.sessions.get(id)
    if (!s) return
    if (s.turn) await this.engine.cancel(id).catch(() => {})
    if (s.engineActive) await this.engine.destroySession(id).catch(() => {})
    s.engineActive = false
    this.store.flush(id)
    this.sessions.delete(id)
  }

  // ---------- prompt / turn ----------

  private async prompt(id: string, blocks: ContentBlock[], cx: AgentContext): Promise<PromptResponse> {
    const s = this.mustSession(id)
    if (s.turn) throw RequestError.invalidRequest('session is busy')
    await this.ensureActive(s)
    s.lastCx = cx

    const text = blocks.map((b) => (b.type === 'text' ? b.text : b.type === 'resource_link' ? `@${b.uri}` : '')).filter(Boolean).join('\n')
    const mentions = blocks.filter((b) => b.type === 'resource_link' && b.uri.startsWith('file://')).map((b) => ({ type: 'file' as const, path: (b as { uri: string }).uri.slice('file://'.length) }))

    const now = Date.now()
    s.stored.messages.push({ id: `u-${now}`, role: 'user', text, at: now, toolCalls: [] })
    if (!s.stored.title) s.stored.title = text.replace(/\s+/g, ' ').slice(0, 60)
    const message: StoredMessage = { id: `a-${now}`, role: 'assistant', text: '', at: now, toolCalls: [] }
    s.stored.messages.push(message)
    this.setStatus(s, 'running')

    return new Promise<PromptResponse>((resolve, reject) => {
      s.turn = { cx, resolve, reject, message, streamed: '' }
      this.engine.sendMessage(id, text, mentions).catch((err: Error) => {
        s.turn = null
        this.setStatus(s, 'error')
        reject(err)
      })
    })
  }

  private onTurnStopped(info: EngineTurnStopped): void {
    const s = this.sessions.get(info.sessionId)
    if (!s) return
    if (info.contextUsed && info.contextWindow) s.stored.context = { used: info.contextUsed, window: info.contextWindow }
    this.finishTurn(s, info)
  }

  private finishTurn(s: LiveSession, info: EngineTurnStopped): void {
    const turn = s.turn
    s.turn = null
    const status = info.stopReason === 'complete' ? 'idle' : info.stopReason === 'interrupted' ? 'interrupted' : info.stopReason === 'error' ? 'error' : 'idle'
    if (info.error) s.stored.lastError = info.error
    this.setStatus(s, status)
    this.store.flush(s.stored.id)
    if (!turn) return
    if (info.stopReason === 'error') {
      turn.reject(new Error(info.error ?? 'turn failed'))
      return
    }
    const stopReason: StopReason = info.stopReason === 'interrupted' ? 'cancelled' : info.stopReason === 'max_turns' ? 'max_turn_requests' : 'end_turn'
    const u = info.usage
    turn.resolve({
      stopReason,
      usage: u
        ? {
            inputTokens: u.input_tokens ?? 0,
            outputTokens: u.output_tokens ?? 0,
            totalTokens: (u.input_tokens ?? 0) + (u.output_tokens ?? 0),
            cachedReadTokens: u.cache_read_input_tokens ?? null,
            cachedWriteTokens: u.cache_creation_input_tokens ?? null,
          }
        : null,
    })
  }

  private setStatus(s: LiveSession, status: StoredSession['status']): void {
    s.stored.status = status
    this.store.touch(s.stored)
  }

  // ---------- 事件翻译 ----------

  private notifyClient(s: LiveSession, update: SessionUpdate): void {
    const cx = s.turn?.cx ?? s.lastCx ?? [...this.clients].at(-1)
    if (!cx) return
    void cx.notify(methods.client.session.update, { sessionId: s.stored.id, update }).catch((err: Error) => this.log(`notify failed: ${err.message}`))
  }

  private onEngineEvent(ev: EngineEvent): void {
    const s = this.sessions.get(ev.session_id)
    if (!s) return
    // 子代理的事件先只记日志，不混进主消息流（第一版）
    if (ev.parent_session_id) return
    const data = (ev.data ?? {}) as Record<string, unknown>
    const turn = s.turn
    const assistant = () => {
      if (turn) return turn.message
      // 后台通知轮：没有活动 prompt，也要有一条 assistant 消息承接
      const last = s.stored.messages.at(-1)
      if (last?.role === 'assistant' && s.stored.status === 'running') return last
      const m: StoredMessage = { id: `a-${Date.now()}`, role: 'assistant', text: '', at: Date.now(), toolCalls: [] }
      s.stored.messages.push(m)
      return m
    }

    switch (ev.type) {
      case 'model_delta': {
        const text = String(data.text ?? '')
        if (!text) return
        assistant().text += text
        if (turn) turn.streamed += text
        this.store.touch(s.stored)
        this.notifyClient(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
        return
      }
      case 'thinking_delta': {
        const text = String(data.text ?? '')
        if (text) this.notifyClient(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } })
        return
      }
      case 'model_done': {
        // 权威全文对账：流式片段可能在背压下丢失
        const full = String(data.text ?? '')
        if (!full) return
        const m = assistant()
        const streamedThisMessage = turn ? turn.streamed : ''
        if (full.startsWith(streamedThisMessage) && full.length > streamedThisMessage.length) {
          const rest = full.slice(streamedThisMessage.length)
          m.text += rest
          this.notifyClient(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: rest } })
        }
        // 一条 turn 里可能有多段 model_done（工具调用之间），累计流式计数从头开始
        if (turn) turn.streamed = ''
        this.store.touch(s.stored)
        return
      }
      case 'tool_call': {
        const id = String(data.id ?? ev.tool_call_id)
        const name = String(data.name ?? '')
        const input = data.input
        const t: StoredToolCall = { id, name, title: toolTitle(name, input), kind: toolKind(name), status: 'in_progress', input, startedAt: Date.now() }
        s.stored.toolCalls[id] = t
        assistant().toolCalls.push(id)
        this.store.touch(s.stored)
        this.notifyClient(s, this.toolCallUpdate(t, false))
        return
      }
      case 'tool_result': {
        const id = ev.tool_call_id ?? ''
        const t = s.stored.toolCalls[id]
        if (!t) return
        t.status = data.is_error ? 'failed' : 'completed'
        t.output = typeof data.content === 'string' ? data.content : JSON.stringify(data.content ?? '')
        t.isError = Boolean(data.is_error)
        t.endedAt = Date.now()
        this.store.touch(s.stored)
        this.notifyClient(s, this.toolCallUpdate(t, true))
        return
      }
      case 'agent_result': {
        const id = ev.tool_call_id ?? ''
        const t = s.stored.toolCalls[id]
        if (!t) return
        t.output = String(data.content ?? '')
        t.status = data.status === 'error' ? 'failed' : 'completed'
        this.store.touch(s.stored)
        this.notifyClient(s, this.toolCallUpdate(t, true))
        return
      }
      case 'todo_update': {
        const todos = (data.todos as Record<string, unknown>[]) ?? []
        this.notifyClient(s, {
          sessionUpdate: 'plan',
          entries: todos.map((t) => ({
            content: String(t.subject ?? t.content ?? t.title ?? t.description ?? ''),
            status: t.status === 'completed' || t.status === 'done' ? 'completed' : t.status === 'in_progress' ? 'in_progress' : 'pending',
            priority: 'medium',
          })),
        })
        return
      }
      case 'usage': {
        const used = Number(data.context_used ?? 0)
        const size = Number(data.context_window ?? 0)
        if (used && size) {
          s.stored.context = { used, window: size }
          this.notifyClient(s, { sessionUpdate: 'usage_update', used, size })
        }
        return
      }
      case 'session_summary': {
        // 引擎每轮都会重新总结；标题只取第一次，之后会话名保持稳定
        const summary = String(data.summary ?? '')
        if (!summary || s.stored.title) return
        s.stored.title = summary
        this.store.touch(s.stored)
        this.notifyClient(s, { sessionUpdate: 'session_info_update', title: summary, updatedAt: s.stored.updatedAt })
        return
      }
      case 'send_user_message': {
        const text = String(data.message ?? '')
        if (!text) return
        assistant().text += (assistant().text ? '\n\n' : '') + text
        this.store.touch(s.stored)
        this.notifyClient(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
        return
      }
      case 'task_notification': {
        const desc = String(data.description ?? data.agent_type ?? '子代理')
        const status = String(data.status ?? '')
        this.notifyClient(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: `后台任务「${desc}」${status === 'completed' ? '完成' : status}` } })
        return
      }
      case 'error': {
        const kind = data.kind
        const msg = String(data.error ?? '')
        if (kind === 'transient_retry') {
          this.notifyClient(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: `上游暂时出错，正在重试（第 ${data.attempt} 次）` } })
          return
        }
        s.stored.lastError = msg
        this.store.touch(s.stored)
        this.notifyClient(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `\n\n⚠️ ${msg}` } })
        return
      }
      case 'user_message':
      case 'model_start':
      case 'turn_done':
      case 'compaction':
      case 'report_findings':
        return
      default:
        this.log(`unhandled engine event: ${ev.type}`)
    }
  }

  private toolCallUpdate(t: StoredToolCall, withOutput: boolean): SessionUpdate {
    const base = {
      toolCallId: t.id,
      title: t.title,
      name: t.name,
      kind: t.kind as ToolKind,
      status: t.status,
      rawInput: t.input,
      locations: toolLocations(t.name, t.input),
    }
    if (!withOutput) return { sessionUpdate: 'tool_call', ...base }
    return {
      sessionUpdate: 'tool_call_update',
      ...base,
      content: t.output ? [{ type: 'content', content: { type: 'text', text: t.output } }] : [],
      rawOutput: t.output,
    }
  }

  // ---------- 审批 ----------

  private async onPermission(req: EnginePermissionRequest): Promise<void> {
    const s = this.sessions.get(req.sessionId)
    const cx = s?.turn?.cx ?? s?.lastCx ?? [...this.clients].at(-1)
    if (!s || !cx) {
      await this.engine.respondPermission(req.requestId, false)
      return
    }
    const existing = req.toolCallId ? s.stored.toolCalls[req.toolCallId] : undefined
    const title = existing?.title ?? toolTitle(req.tool, req.input)
    try {
      const r = await cx.request(methods.client.session.requestPermission, {
        sessionId: s.stored.id,
        toolCall: { toolCallId: req.toolCallId ?? req.requestId, title, name: req.tool, kind: toolKind(req.tool), status: 'pending', rawInput: req.input },
        options: PERMISSION_OPTIONS,
      })
      if (r.outcome.outcome === 'cancelled') {
        await this.engine.respondPermission(req.requestId, false)
        return
      }
      const approved = r.outcome.optionId === 'allow' || r.outcome.optionId === 'allow_always'
      await this.engine.respondPermission(req.requestId, approved, r.outcome.optionId === 'allow_always')
    } catch (err) {
      this.log(`permission request failed: ${(err as Error).message}`)
      await this.engine.respondPermission(req.requestId, false).catch(() => {})
    }
  }

  async shutdown(): Promise<void> {
    for (const id of [...this.sessions.keys()]) await this.closeSession(id)
    this.store.flushAll()
    await this.engine.stop()
  }
}

// ---------- 工具展示 ----------

function pick(input: unknown, keys: string[]): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const o = input as Record<string, unknown>
  for (const k of keys) if (typeof o[k] === 'string' && o[k]) return o[k] as string
  return undefined
}

export function toolTitle(name: string, input: unknown): string {
  const target = pick(input, ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'description', 'prompt', 'name'])
  return target ? `${name} ${target.length > 120 ? target.slice(0, 120) + '…' : target}` : name
}

export function toolKind(name: string): ToolKind {
  switch (name) {
    case 'Read':
    case 'Glob':
    case 'Grep':
    case 'McpListResources':
    case 'McpReadResource':
    case 'LSP':
      return name === 'Read' ? 'read' : 'search'
    case 'Write':
    case 'Edit':
    case 'NotebookEdit':
      return 'edit'
    case 'Bash':
    case 'PowerShell':
    case 'TaskStop':
      return 'execute'
    case 'WebFetch':
    case 'WebSearch':
      return 'fetch'
    case 'Agent':
      return 'think'
    case 'EnterPlanMode':
    case 'ExitPlanMode':
      return 'switch_mode'
    default:
      return 'other'
  }
}

function toolLocations(name: string, input: unknown): { path: string }[] {
  const p = pick(input, ['file_path', 'path', 'notebook_path'])
  return p && ['Read', 'Write', 'Edit', 'NotebookEdit'].includes(name) ? [{ path: p }] : []
}
