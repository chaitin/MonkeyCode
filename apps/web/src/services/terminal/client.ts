/**
 * [INPUT]: 依赖 ACP、目标能力、端点供给、统一错误解包与界面显示器。
 * [OUTPUT]: 提供会话内槽位和标签入口、明确创建、按实例隔离的恢复与有限显示缓存。
 * [POS]: 终端业务服务；组件挂载只查询，用户动作才创建或结束进程。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ClientContext } from '@agentclientprotocol/sdk'
import { DEVICE_UUID_PATTERN, ErrorCode, deviceKey, errorCode, isTerminalOpen, isTerminalState, parseTerminalCapabilities, parseTerminalList, type RuntimeEndpoint, type TerminalCapabilities, type TerminalIdentity, type TerminalList, type TerminalOpen, type TerminalServerFrame, type TerminalSize, type TerminalState } from '@monkeyai/protocol'
import { TerminalWorkspace } from './workspace.ts'
import { TerminalConnection } from './connection.ts'
import { errorMessage } from '../../shared/errors.ts'

export interface TerminalDisplay {
  write(frame: Extract<TerminalServerFrame, { type: 'output' | 'size' | 'exit' }>): Promise<void>
  reset(size: TerminalSize): void
  dispose(): void
  memory?(): number
}
export interface TerminalViewState {
  info: TerminalState | null
  phase: 'idle' | 'loading' | 'connecting' | 'ready' | 'offline' | 'unsupported'
  error: string | null
  historyLost: boolean
  inputUnknown: boolean
  controlling: boolean
  stale: boolean
  activeLimitReached: boolean
}
interface Binding { agent: ClientContext; endpoint: RuntimeEndpoint; support: TerminalCapabilities }
interface Saved { runtimeInstanceId?: string; terminalId?: string; viewId: string; viewGeneration: number; pending?: TerminalOpen; inputUnconfirmed?: boolean }
export interface TerminalScope { accountId: string; sessionId: string; slot?: number }

const uuidPattern = new RegExp(DEVICE_UUID_PATTERN)
const validID = (value: unknown): value is string => typeof value === 'string' && value === value.toLowerCase() && uuidPattern.test(value)
function savedView(value: unknown, scope: TerminalScope): Saved | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const data = value as Record<string, unknown>
  if (!validID(data.viewId) || typeof data.viewGeneration !== 'number' || !Number.isSafeInteger(data.viewGeneration) || data.viewGeneration < 0 || data.viewGeneration >= Number.MAX_SAFE_INTEGER) return null
  const hasIdentity = data.runtimeInstanceId !== undefined || data.terminalId !== undefined
  if (hasIdentity && (!validID(data.runtimeInstanceId) || !validID(data.terminalId))) return null
  if (data.inputUnconfirmed !== undefined && typeof data.inputUnconfirmed !== 'boolean') return null
  if (data.pending !== undefined && (!isTerminalOpen(data.pending) || data.pending.sessionId !== scope.sessionId || (data.pending.slot ?? 0) !== (scope.slot ?? 0) || data.pending.runtimeInstanceId !== data.runtimeInstanceId || data.pending.terminalId !== data.terminalId)) return null
  return { viewId: data.viewId, viewGeneration: data.viewGeneration,
    ...(hasIdentity ? { runtimeInstanceId: data.runtimeInstanceId as string, terminalId: data.terminalId as string } : {}),
    ...(data.pending !== undefined ? { pending: data.pending as TerminalOpen } : {}), ...(data.inputUnconfirmed === true ? { inputUnconfirmed: true } : {}) }
}

export class TerminalClient {
  readonly getEndpoint: (rejectedToken?: string) => Promise<RuntimeEndpoint | null>
  binding: Binding | null = null
  private support: TerminalCapabilities | null = null
  private readonly listeners = new Set<() => void>()
  private readonly workspaces = new Map<string, TerminalWorkspace>()
  private readonly entries = new Map<string, TerminalSession>()
  constructor(getEndpoint: (rejectedToken?: string) => Promise<RuntimeEndpoint | null>) { this.getEndpoint = getEndpoint }
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  readonly snapshot = (): TerminalCapabilities | null => this.support
  attach(agent: ClientContext, endpoint: RuntimeEndpoint | undefined, value: unknown): void {
    this.detach()
    this.support = parseTerminalCapabilities(value)
    if (endpoint && this.support) this.binding = { agent, endpoint, support: this.support }
    else this.support = null
    for (const entry of this.entries.values()) entry.rebind()
    for (const workspace of this.workspaces.values()) workspace.rebind()
    for (const listener of this.listeners) listener()
  }
  detach(): void {
    this.binding = null; this.support = null
    for (const entry of this.entries.values()) entry.suspend()
    for (const listener of this.listeners) listener()
  }
  session(scope: TerminalScope): TerminalSession {
    const key = JSON.stringify([scope.accountId, scope.sessionId, scope.slot ?? 0])
    let entry = this.entries.get(key)
    if (!entry) { entry = new TerminalSession(this, scope); this.entries.set(key, entry) }
    return entry
  }
  workspace(scope: TerminalScope): TerminalWorkspace {
    const key = JSON.stringify([scope.accountId, scope.sessionId])
    let workspace = this.workspaces.get(key)
    if (!workspace) { workspace = new TerminalWorkspace(this, scope); this.workspaces.set(key, workspace) }
    return workspace
  }
  async list(): Promise<TerminalList> {
    const binding = this.requireBinding()
    const result = parseTerminalList(await binding.agent.request('_monkeyai/terminal/list', {}))
    if (this.binding !== binding || !result || result.runtimeInstanceId !== binding.support.runtimeInstanceId) throw new Error(ErrorCode.terminalStaleInstance)
    return result
  }
  async end(identity: TerminalIdentity): Promise<void> {
    const binding = this.requireBinding()
    if (identity.runtimeInstanceId !== binding.support.runtimeInstanceId) throw new Error(ErrorCode.terminalStaleInstance)
    await binding.agent.request('_monkeyai/terminal/close', identity)
    if (this.binding !== binding) return
    for (const entry of this.entries.values()) {
      const info = entry.snapshot().info
      if (info?.sessionId === identity.sessionId && info.runtimeInstanceId === identity.runtimeInstanceId && info.terminalId === identity.terminalId) await entry.refresh()
    }
  }
  requireBinding(): Binding { if (!this.binding) throw new Error(ErrorCode.terminalUnavailable); return this.binding }
  trim(): void {
    const cached = [...this.entries.values()].filter(entry => !entry.visible && entry.display).sort((a, b) => b.lastVisible - a.lastVisible)
    let budget = 32 * 1024 * 1024
    for (const [index, entry] of cached.entries()) {
      const cost = entry.display?.memory?.() ?? budget + 1
      if (index >= 2 || cost > budget) entry.evictDisplay()
      else budget -= cost
    }
  }
}

export class TerminalSession {
  private readonly client: TerminalClient
  readonly scope: TerminalScope
  visible = false
  lastVisible = 0
  display: TerminalDisplay | null = null
  private state: TerminalViewState = { info: null, phase: 'idle', error: null, historyLost: false, inputUnknown: false, controlling: false, stale: false, activeLimitReached: false }
  private readonly listeners = new Set<() => void>()
  private connection: TerminalConnection | null = null
  private serial = 0
  private lastSeq = 0
  private saved: Saved = { viewId: crypto.randomUUID(), viewGeneration: 0 }
  private savedKey = ''
  private intent: Promise<void> | null = null
  private creation: Promise<void> | null = null
  private restoring: Promise<void> | null = null
  private restoreGeneration = 0
  private reconnect: ReturnType<typeof setTimeout> | null = null
  private retry = 0
  private rendering: Promise<void> = Promise.resolve()
  private draining: Promise<void> = Promise.resolve()

  constructor(client: TerminalClient, scope: TerminalScope) { this.client = client; this.scope = scope }
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  readonly snapshot = (): TerminalViewState => this.state
  private update(change: Partial<TerminalViewState>): void { this.state = { ...this.state, ...change }; for (const listener of this.listeners) listener() }
  get remote(): boolean { return this.client.binding?.endpoint.target?.transport === 'relay' }

  private storageKey(): string {
    const endpoint = this.client.binding?.endpoint
    return 'monkeyai.terminal.' + JSON.stringify([endpoint?.target ? deviceKey(endpoint.target) : 'local', this.scope.accountId, this.scope.sessionId, ...(this.scope.slot ? [this.scope.slot] : [])])
  }
  private loadSaved(): void {
    const key = this.storageKey()
    if (key === this.savedKey) return
    this.savedKey = key
    this.saved = { viewId: crypto.randomUUID(), viewGeneration: 0 }
    try {
      this.saved = savedView(JSON.parse(sessionStorage.getItem(key) ?? 'null'), this.scope) ?? this.saved
    } catch { /* 存储不可用时保留本次页面内的引用。 */ }
  }
  private save(): void { try { sessionStorage.setItem(this.savedKey, JSON.stringify(this.saved)) } catch { /* 不保存票据或输入，页面存储失败不重发操作。 */ } }

  private bindIdentity(runtimeInstanceId: string, terminalId: string): void {
    if (this.saved.runtimeInstanceId !== runtimeInstanceId || this.saved.terminalId !== terminalId) {
      this.saved = { runtimeInstanceId, terminalId, viewId: crypto.randomUUID(), viewGeneration: 0 }
      this.update({ inputUnknown: false, historyLost: false, error: null })
    }
    this.save()
  }

  private inputPending(pending: boolean): void {
    if (this.saved.inputUnconfirmed === pending) return
    this.saved.inputUnconfirmed = pending; this.save()
  }

  rebind(): void {
    if (!this.client.binding) { this.update({ phase: 'unsupported', controlling: false }); return }
    this.loadSaved()
    const stale = Boolean(this.saved.runtimeInstanceId && this.saved.runtimeInstanceId !== this.client.binding.support.runtimeInstanceId)
    this.update({ stale, phase: 'idle', error: stale ? ErrorCode.terminalStaleInstance : null, inputUnknown: this.saved.inputUnconfirmed === true })
    const binding = this.client.binding
    if (this.visible && !stale) void this.resume().catch(error => { if (this.client.binding === binding && this.visible) this.failed(error) })
  }
  suspend(): void {
    this.restoreGeneration++; this.restoring = null
    this.disconnect()
    this.update({ phase: 'offline', controlling: false })
  }
  private disconnect(): void {
    this.serial++
    const prior = this.connection
    this.connection = null; prior?.close()
    if (prior) this.draining = Promise.all([this.draining, prior.settled]).then(() => {})
    if (this.reconnect) clearTimeout(this.reconnect)
    this.reconnect = null
  }
  show(display: TerminalDisplay): void {
    this.visible = true; this.lastVisible = Date.now(); this.display = display
    this.rebind()
  }
  hide(): void { this.visible = false; this.suspend(); this.client.trim() }
  dropDisplay(): void { this.display?.dispose(); this.display = null; this.lastSeq = 0 }
  evictDisplay(): void { const display = this.display; void this.draining.then(() => this.rendering).then(() => { if (!this.visible && this.display === display) this.dropDisplay() }) }

  async refresh(): Promise<TerminalState> {
    const binding = this.client.requireBinding()
    this.loadSaved()
    const value: unknown = await binding.agent.request('_monkeyai/terminal/get', { sessionId: this.scope.sessionId, ...(this.scope.slot ? { slot: this.scope.slot } : {}) })
    if (this.client.binding !== binding || !isTerminalState(value) || value.sessionId !== this.scope.sessionId || (value.slot ?? 0) !== (this.scope.slot ?? 0) || value.runtimeInstanceId !== binding.support.runtimeInstanceId) throw new Error(ErrorCode.terminalStaleInstance)
    const previous = this.state.info
    if (previous?.runtimeInstanceId === value.runtimeInstanceId && previous.slotRevision > value.slotRevision) return previous
    this.update({ info: value }); return value
  }

  firstOpen(size: TerminalSize = { cols: 80, rows: 24 }): Promise<void> {
    if (this.intent) return this.intent
    const task = (async () => {
      const info = await this.refresh()
      if (info.state === 'empty' && info.slotRevision === 0 && !info.deleting && !this.saved.terminalId && !this.state.stale) await this.create(size)
      else await this.resume()
    })()
    this.intent = task
    void task.finally(() => { if (this.intent === task) this.intent = null }).catch(() => {})
    return task
  }

  create(size: TerminalSize = { cols: 80, rows: 24 }): Promise<void> {
    if (this.creation) return this.creation
    const task = this.createTerminal(size)
    this.creation = task
    void task.finally(() => { if (this.creation === task) this.creation = null }).catch(() => {})
    return task
  }

  private async createTerminal(size: TerminalSize): Promise<void> {
    this.update({ phase: 'loading', error: null, activeLimitReached: false })
    const binding = this.client.requireBinding()
    if (this.scope.slot && !binding.support.multiplePerSession) throw new Error(ErrorCode.terminalUnavailable)
    const info = await this.refresh()
    if (this.client.binding !== binding) return
    this.update({ stale: false })
    if (info.state === 'running' || info.state === 'starting' || info.state === 'closing') { await this.resume(); return }
    if (info.deleting) throw new Error(ErrorCode.terminalConflict)
    const pending = this.saved.pending
    const request: TerminalOpen = pending && pending.runtimeInstanceId === info.runtimeInstanceId && pending.expectedRevision === info.slotRevision
      ? pending : { sessionId: this.scope.sessionId, runtimeInstanceId: info.runtimeInstanceId, terminalId: crypto.randomUUID(), expectedRevision: info.slotRevision, ...(this.scope.slot ? { slot: this.scope.slot } : {}), ...size }
    this.bindIdentity(request.runtimeInstanceId, request.terminalId)
    this.saved.pending = request
    this.save()
    try { await binding.agent.request('_monkeyai/terminal/open', request) }
    catch (error) {
      if (this.client.binding !== binding) return
      const current = await this.refresh()
      if (current.state === 'empty' || current.state === 'failed') throw error
    }
    if (this.client.binding !== binding) return
    delete this.saved.pending; this.save()
    this.suspend(); await this.draining; await this.rendering
    this.display?.reset(size); this.lastSeq = 0
    this.update({ stale: false, historyLost: false, inputUnknown: false })
    await this.resume()
  }

  resume(): Promise<void> {
    if (this.restoring) return this.restoring
    const task = this.restoreTerminal(this.client.binding, this.restoreGeneration)
    this.restoring = task
    void task.finally(() => { if (this.restoring === task) this.restoring = null }).catch(() => {})
    return task
  }

  private async restoreTerminal(binding: Binding | null, generation: number): Promise<void> {
    if (!binding || this.state.stale) return
    const current = () => this.client.binding === binding && this.restoreGeneration === generation
    this.loadSaved()
    let info = await this.refresh()
    if (!current()) return
    const until = Date.now() + 10_000
    while (this.visible && (info.state === 'starting' || info.state === 'closing') && !info.lastError && Date.now() < until) {
      this.update({ phase: 'loading' }); await new Promise(resolve => setTimeout(resolve, 100))
      if (!current()) return
      info = await this.refresh()
      if (!current()) return
    }
    if (info.state === 'empty' || info.state === 'starting' || info.state === 'closing' || !info.terminalId) {
      const pending = (info.state === 'starting' || info.state === 'closing') && !info.lastError
      this.update({ phase: pending ? 'loading' : 'idle' })
      if (pending) this.retryConnection()
      return
    }
    if (this.saved.terminalId && (this.saved.terminalId !== info.terminalId || this.saved.runtimeInstanceId !== info.runtimeInstanceId)) {
      this.disconnect(); await this.draining; await this.rendering
      if (!current()) return
      this.display?.reset(info.initialSize); this.lastSeq = 0
    }
    this.bindIdentity(info.runtimeInstanceId, info.terminalId)
    if (['exited', 'closed', 'failed'].includes(info.state) && (info.firstSeq > info.lastSeq || this.display && this.lastSeq >= info.lastSeq)) { this.disconnect(); this.update({ phase: 'idle', controlling: false }); return }
    if (!this.visible || !this.display) return
    await this.connect(info)
  }

  private async connect(info: TerminalState): Promise<void> {
    const serial = ++this.serial
    const prior = this.connection; this.connection = null; prior?.close()
    if (prior) await prior.settled
    await this.draining
    await this.rendering
    if (serial !== this.serial || !this.visible || !this.display) return
    if (this.lastSeq + 1 < info.firstSeq) { this.update({ historyLost: true, phase: 'idle', error: ErrorCode.terminalHistoryLost }); return }
    if (this.lastSeq === 0) this.display.reset(info.initialSize)
    const binding = this.client.requireBinding()
    if (this.saved.viewGeneration >= Number.MAX_SAFE_INTEGER - 1) this.saved = { ...this.saved, viewId: crypto.randomUUID(), viewGeneration: 0 }
    const reattach = this.saved.viewGeneration > 0
    this.saved.viewGeneration++; this.save()
    this.update({ phase: 'connecting', error: null, controlling: false })
    const displayAtConnect = this.display
    const savedKey = this.savedKey
    const ownsInputRecord = () => this.savedKey === savedKey && this.saved.runtimeInstanceId === info.runtimeInstanceId && this.saved.terminalId === info.terminalId
    const connection = new TerminalConnection({ endpoint: binding.endpoint, getEndpoint: this.client.getEndpoint,
      identity: { sessionId: this.scope.sessionId, runtimeInstanceId: info.runtimeInstanceId, terminalId: info.terminalId! },
      viewId: this.saved.viewId, viewGeneration: this.saved.viewGeneration, afterSeq: this.lastSeq, reattach,
      output: frame => {
        const task = this.rendering.then(async () => { if (displayAtConnect && this.display === displayAtConnect) { await displayAtConnect.write(frame); this.lastSeq = frame.seq } })
        this.rendering = task.catch(() => {}); return task
      },
      message: frame => { if (this.connection === connection) this.received(frame) },
      inputPending: pending => { if (ownsInputRecord()) this.inputPending(pending) },
      unknownInput: () => { if (ownsInputRecord()) { this.inputPending(true); this.update({ inputUnknown: true, controlling: false }) } },
      disconnected: error => { if (this.connection !== connection) return; this.update({ phase: 'offline', controlling: false, error: error?.message ?? null }); this.retryConnection() },
    })
    this.connection = connection
    try { await connection.open() } catch (error) { if (this.connection === connection) { this.failed(error); this.retryConnection() } }
  }

  private received(frame: TerminalServerFrame): void {
    if (frame.type === 'attached') {
      const previous = this.state.info
      this.update({ info: previous && previous.controlGeneration > frame.controlGeneration ? { ...frame, controlGeneration: previous.controlGeneration, controller: previous.controller, controlPending: previous.controlPending } : frame })
    }
    if (frame.type === 'replay_end') { this.retry = 0; this.update({ phase: 'ready' }) }
    if (frame.type === 'exit') this.update({ info: this.state.info ? { ...this.state.info, state: frame.reason === 'closed' ? 'closed' : frame.reason === 'failed' ? 'failed' : 'exited', exitCode: frame.exitCode, outputTruncated: frame.outputTruncated } : null })
    if (frame.type === 'size' && this.state.info) this.update({ info: { ...this.state.info, cols: frame.cols, rows: frame.rows } })
    if (frame.type === 'control' && this.state.info) this.update({ info: { ...this.state.info, controlGeneration: frame.controlGeneration, controller: frame.controller ?? undefined, controlPending: frame.pending } })
    if (frame.type === 'error') {
      this.update({ error: frame.code })
      if (frame.code === ErrorCode.terminalHistoryLost) { this.connection?.close(); this.update({ historyLost: true, phase: 'idle' }) }
      if (frame.code === ErrorCode.terminalStaleInstance) { this.connection?.close(); this.update({ stale: true, phase: 'idle' }) }
      if (frame.code === ErrorCode.terminalConflict && frame.reason === 'view_expired') { this.saved.viewId = crypto.randomUUID(); this.saved.viewGeneration = 0; this.save(); this.connection?.close(); this.retryConnection() }
    }
    this.update({ controlling: Boolean(this.connection?.canInput) && !this.state.inputUnknown })
  }
  private retryConnection(): void {
    if (!this.visible || !this.client.binding || this.state.stale || this.state.historyLost || this.reconnect) return
    this.reconnect = setTimeout(() => { this.reconnect = null; void this.resume().catch(error => this.failed(error)) }, Math.min(5000, 250 * 2 ** this.retry++))
  }
  report(error: unknown): void { this.failed(error) }
  private failed(error: unknown): void {
    const code = errorCode(errorMessage(error)) ?? ErrorCode.terminalUnavailable
    const data = error && typeof error === 'object' && 'data' in error ? error.data : null
    const activeLimitReached = code === ErrorCode.terminalLimitReached && data !== null && typeof data === 'object' && 'resource' in data && data.resource === 'active_terminals'
    this.update({ error: code, phase: 'offline', controlling: false, activeLimitReached })
  }
  async recentOutput(): Promise<void> { const info = await this.refresh(); this.suspend(); await this.draining; await this.rendering; this.display?.reset(info); this.lastSeq = info.firstSeq - 1; this.update({ historyLost: false, error: null }); await this.connect(info) }
  acknowledgeInput(): void { this.inputPending(false); this.update({ inputUnknown: false, controlling: Boolean(this.connection?.canInput) }) }
  input(data: Uint8Array): void { if (!this.state.controlling) return; try { this.connection?.write(data) } catch (error) { this.update({ error: errorCode(error) ?? ErrorCode.terminalLimitReached }) } }
  resize(size: TerminalSize): void { if (this.state.controlling) this.connection?.resize(size) }
  claim(): void { this.connection?.claim() }
  async settleCreation(): Promise<void> {
    if (this.intent) await this.intent.catch(() => {})
    if (this.creation) await this.creation.catch(() => {})
  }
  async end(): Promise<void> { const info = this.state.info; if (info?.terminalId) await this.client.end({ sessionId: this.scope.sessionId, runtimeInstanceId: info.runtimeInstanceId, terminalId: info.terminalId }) }
}
