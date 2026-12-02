/**
 * [INPUT]: 依赖浏览器桥接、会话授权、引擎注入的父子会话身份、操作记录与 MCP 服务。
 * [OUTPUT]: 提供浏览器执行、子代理父会话授权继承、路径上传、跨重启浏览器选择、未知结果与弹窗恢复及界面只读查询。
 * [POS]: 桌面浏览器能力的业务入口；父子代理共享页面控制边界，操作记录及产物按调用会话隔离，本地文件仅交内置宿主复核目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { EventEmitter } from 'node:events'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { BROWSER_URL_LIMIT, BROWSER_ID, BROWSER_PROTOCOL_VERSION, BROWSER_TOOL_NAMES, BROWSER_UI_CHANGED, BROWSER_UI_TOOLS, BrowserControlError, browserCapabilities, browserOrigin, browserToolAccess, negotiateBrowserProtocol, parseBrowserTool, type BrowserBridgeRequest, type BrowserConnection, type BrowserExtensionEvent, type BrowserExtensionGrant, type BrowserHostDescriptor, type BrowserListedTab, type BrowserMention, type BrowserOperation, type BrowserPage, type BrowserResult, type BrowserSearchEngine, type BrowserScope, type BrowserSessionRegistration, type BrowserSessionState, type BrowserTab, type BrowserToolArguments, type BrowserToolName, type BrowserWireResult } from '@monkeyai/protocol/browser'
import type { BrowserBridge } from './native-bridge.ts'
import type { BrowserResearchPage, BrowserResearchResult } from './research.ts'
import { browserRecoveryKey } from '@monkeyai/protocol/browser'
import { BrowserOperationStore, type BrowserOperationRecord } from './operations.ts'
import { BrowserMcpServer, sameBrowserToken } from './mcp-server.ts'
import { UiMcpEndpoint, structuredResult } from '@monkeyai/capability-kit'
import type { BrowserUploadLease } from './uploads.ts'
import type { EmbeddedBrowserControl } from './embedded.ts'

type Target = { explicitOnly?: boolean; scope: BrowserScope; tab: BrowserTab; rawTabId: number; controlVersion: number; userPaused?: boolean; active?: AbortController; activeTool?: BrowserToolName; recoverySnapshot?: { id: string; operationId: string; revision: number }; tail: Promise<void>; queued: number }
type BuiltinPageQueue = { scope: BrowserScope; rawTabId: number; tail: Promise<void>; queued: number; active?: AbortController }
const RECOVERY: Record<string, string> = {
  page_text_changed: 'Discard partial text and restart from the original URL; do not substitute another tab.',
  browser_mention_unavailable: 'The explicitly mentioned browser or page is no longer available or has changed. Ask the user to select it again; never substitute another tab or browser.',
  invalid_browser_identity: 'The engine did not attach its tool call identity, so this action cannot be made safe to retry. Report this; do not work around it.',
  tab_not_granted: 'Call browser_tabs for the current list; a tab another conversation is driving is not in it.',
  stale_ref: 'Get a fresh browser_snapshot and use its references.',
  paused: 'Wait for the user to resume browser control.',
  user_control: 'The user has taken over. Wait for them to resume.',
  outcome_unknown: 'The action may already have happened. Do not repeat it. If a JavaScript dialog is open, inspect it with browser_dialogs and handle that exact dialog first. Inspect the page with browser_snapshot, then call browser_recover with that snapshotId once you have checked the result. Omit operationId to use the original uncertain action, or use unknownOperationId from this response or browser_tabs, never the operationId of a later blocked request.',
  origin_not_granted: 'The tab left the web, so it can no longer be read or controlled.',
  browser_disconnected: 'Ask the user to reconnect the MonkeyAI browser extension.',
  model_vision_unavailable: 'Use browser_snapshot, or select a model that supports images.',
  browser_research_unavailable: 'Use WebSearch/WebFetch, or provide local source material. Built-in browser research requires an online desktop host.',
  browser_builtin_unavailable: 'The design built-in browser is unavailable. Keep the resolved URL and ask the user to reopen it after the desktop host reconnects.',
  unsupported_capability: 'This browser connection does not support that tool. Check the tools returned for this tab by browser_tabs, or update the browser extension.',
}
const CLOSED_DURING_READ = Symbol('closed-during-read')
function id(value: unknown): string { if (typeof value !== 'string' || !BROWSER_ID.test(value)) throw new BrowserControlError('invalid_browser_identity'); return value }
function pageTools(tools: BrowserToolName[]): BrowserToolName[] { return [...new Set<BrowserToolName>([...tools, 'browser_recover'])] }
function publicPage(page: BrowserPage, allowLocalFiles = false): BrowserPage {
  if (!page || typeof page.url !== 'string' || page.url.length > BROWSER_URL_LIMIT || typeof page.title !== 'string' || typeof page.documentVersion !== 'string') throw new BrowserControlError('invalid_bridge_message')
  browserOrigin(page.url, allowLocalFiles)
  return { url: page.url, title: page.title.slice(0, 1024), documentVersion: id(page.documentVersion) }
}

/**
 * 引擎重启换凭据后，界面那条路（经 runtime 的 /cap）要等 runtime 收到新清单才换头；这段时间旧凭据照样认。
 * 与 design-provider 的同一常量保持一致。
 */
const PREVIOUS_BEARER_GRACE_MS = 30_000

export class BrowserService extends EventEmitter {
  private bridge: BrowserBridge
  private storeFor: (accountId: string) => BrowserOperationStore
  private sessions = new Map<string, BrowserSessionRegistration>()
  private targets = new Map<string, Target>()
  private builtinPages = new Map<string, BuiltinPageQueue>()
  private discovered = new Map<string, { connectionId: string; rawTabId: number; url: string; title: string; scope?: BrowserScope }>()
  private locale = ''
  private connections = new Map<string, BrowserConnection>()
  private executing = new Map<string, { hash: string; task: Promise<CallToolResult> }>()
  private descriptor: BrowserHostDescriptor | null = null
  /** 上一代凭据与它的宽限截止时间；只给界面那条路用，引擎那条路立刻失效 */
  private previousBearer: { value: string; until: number } | null = null
  private accountId: string | null = null
  private revision = 0
  private mcp: BrowserMcpServer
  private ui: UiMcpEndpoint
  private expiry: ReturnType<typeof setInterval>
  private readonly research: ((scope: BrowserScope, queries: string[], signal: AbortSignal, engine?: BrowserSearchEngine) => Promise<BrowserResearchResult[]>) | undefined
  private readonly embedded: EmbeddedBrowserControl | undefined
  private readonly builtinOpen: ((scope: BrowserScope, url: string, signal: AbortSignal) => Promise<BrowserResearchPage>) | undefined

  constructor(bridge: BrowserBridge, storeFor: (accountId: string) => BrowserOperationStore, research?: (scope: BrowserScope, queries: string[], signal: AbortSignal, engine?: BrowserSearchEngine) => Promise<BrowserResearchResult[]>, builtinOpen?: (scope: BrowserScope, url: string, signal: AbortSignal) => Promise<BrowserResearchPage>, embedded?: EmbeddedBrowserControl) {
    super(); this.bridge = bridge; this.storeFor = storeFor; this.research = research; this.builtinOpen = builtinOpen; this.embedded = embedded
    this.mcp = new BrowserMcpServer({
      authenticate: token => Boolean(this.descriptor && sameBrowserToken(token, this.descriptor.bearer)),
      authenticateUi: token => this.uiTokenMatches(token),
      call: (name, args, meta, signal) => this.call(name, args, meta, signal),
    })
    // 界面读控制状态、操作记录与产物：经 runtime 的 /cap 转发到这里，变化时推通知
    this.ui = new UiMcpEndpoint({ name: 'monkeyai-browser-ui', version: '1.0.0', tools: BROWSER_UI_TOOLS, call: async (name, args) => this.uiCall(name, args) })
    this.mcp.attachUi(this.ui)
    embedded?.on('event', (scope, event) => {
      if (!('grantId' in event)) return
      const target = this.targets.get(event.grantId)
      if (target?.scope.accountId !== scope.accountId || target.scope.sessionId !== scope.sessionId) return
      void this.onEvent(embedded.connectionId, event).catch(() => this.revokeTarget(target, 'browser_operation_failed'))
    })
    bridge.on('event', (connectionId, event) => { void this.onEvent(connectionId, event).catch(error => {
      const reason = error instanceof BrowserControlError ? error.code : 'invalid_bridge_message'
      try { this.bridge.reject?.(connectionId, reason) } catch { /* A closed connection already revokes its targets. */ }
      this.disconnected(connectionId); this.emit('connectionError', reason)
    }) })
    bridge.on('disconnected', connectionId => this.disconnected(connectionId))
    this.expiry = setInterval(() => {
      for (const target of this.targets.values()) if (!['revoked', 'needs_rebind'].includes(target.tab.state) && target.tab.expiresAt > 0 && target.tab.expiresAt <= Date.now()) this.revokeTarget(target, 'grant_expired')
      if (this.accountId) {
        const uploads = this.storeFor(this.accountId).uploads
        void uploads.collect().catch(() => this.emit('connectionError', 'upload_cleanup_failed'))
        for (const target of this.targets.values()) if (target.tab.uploads?.length) {
          const remaining = uploads.list(target.scope.sessionId, target.tab.id)
          if (remaining.length !== target.tab.uploads.length) { target.tab.uploads = remaining; this.changed(target.scope.sessionId) }
        }
      }
    }, 5000)
    this.expiry.unref()
  }
  async start(): Promise<void> { await this.mcp.start() }
  activateRuntime(accountId: string): BrowserHostDescriptor {
    id(accountId)
    this.invalidate('runtime_replaced')
    this.accountId = accountId
    this.previousBearer = null
    this.descriptor = { revision: ++this.revision, runtimeEpoch: randomUUID(), engineGeneration: 1, endpoint: this.mcp.endpoint, bearer: randomBytes(32).toString('base64url') }
    this.changed()
    return { ...this.descriptor }
  }
  resetEngine(): BrowserHostDescriptor {
    const previous = this.descriptor
    if (!previous) throw new BrowserControlError('browser_unavailable')
    this.invalidate('engine_restarted')
    this.previousBearer = { value: previous.bearer, until: Date.now() + PREVIOUS_BEARER_GRACE_MS }
    this.descriptor = { ...previous, revision: ++this.revision, engineGeneration: previous.engineGeneration + 1, bearer: randomBytes(32).toString('base64url') }
    this.changed()
    return { ...this.descriptor }
  }
  runtimeClosed(): void { this.invalidate('runtime_stopped'); this.previousBearer = null; this.descriptor = null; this.accountId = null; this.changed() }
  /** 界面那条路：当前凭据，或宽限期内刚被换掉的上一代 */
  private uiTokenMatches(token: string): boolean {
    if (!this.descriptor) return false
    if (sameBrowserToken(token, this.descriptor.bearer)) return true
    return this.previousBearer !== null && Date.now() < this.previousBearer.until && sameBrowserToken(token, this.previousBearer.value)
  }
  private invalidate(reason: string): void {
    this.sessions.clear()
    this.discovered.clear()
    for (const target of this.targets.values()) this.revokeTarget(target, reason)
    this.targets.clear()
    for (const page of this.builtinPages.values()) page.active?.abort()
    this.builtinPages.clear()
  }
  register(value: BrowserSessionRegistration): void {
    if (!this.descriptor) throw new BrowserControlError('browser_unavailable')
    id(value.sessionId)
    if (!['auto', 'default', 'plan', 'bypassPermissions'].includes(value.mode) || typeof value.enabled !== 'boolean' || typeof value.supportsImages !== 'boolean' || !Array.isArray(value.tools) || value.tools.some(name => !(BROWSER_TOOL_NAMES as string[]).includes(name))) throw new BrowserControlError('invalid_session_registration')
    const previous = this.sessions.get(value.sessionId)
    this.sessions.set(value.sessionId, { ...value, tools: [...value.tools] })
    for (const target of this.targets.values()) if (target.scope.sessionId === value.sessionId) {
      if (target.activeTool && !value.tools.includes(target.activeTool)) target.active?.abort()
      if (!value.enabled) this.revokeTarget(target, 'tool_disabled')
      else if (value.mode === 'plan' && target.activeTool && browserToolAccess(target.activeTool) === 'interact') target.active?.abort()
      else if (value.stopped) { target.controlVersion++; target.active?.abort(); if (target.tab.state === 'running' || target.tab.state === 'ready') { target.tab.state = 'paused'; target.tab.reason = 'turn_cancelled' } }
      else if (previous?.stopped && target.tab.reason === 'turn_cancelled' && target.tab.state === 'paused') { target.tab.state = 'ready'; delete target.tab.reason }
    }
    for (const page of this.builtinPages.values()) if (page.scope.sessionId === value.sessionId && (!value.enabled || value.mode === 'plan' || value.stopped)) page.active?.abort()
    this.changed(value.sessionId)
  }
  private registered(scope: BrowserScope): BrowserSessionRegistration {
    if (!this.accountId || this.accountId !== scope.accountId || !this.descriptor) throw new BrowserControlError('session_not_registered')
    const registration = this.sessions.get(id(scope.sessionId))
    if (!registration) throw new BrowserControlError('session_not_registered')
    return registration
  }
  /** The extension popup is MonkeyAI's own surface, so it follows the desktop. */
  setLocale(value: string): void {
    if (this.locale === value) return
    this.locale = value
    this.announce()
  }
  private announce(): void {
    for (const connection of this.connections.values()) {
      try { this.bridge.welcome(connection.id, connection.tools, { locale: this.locale }) }
      catch { /* A dropped connection re-announces when it comes back. */ }
    }
  }
  get hostDescriptor(): BrowserHostDescriptor | null { return this.descriptor && { ...this.descriptor } }
  get uiEndpoint(): string { return this.mcp.uiEndpoint }
  private async uiCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const scope = { accountId: this.accountId ?? '', sessionId: id(args.session_id) }
    if (name === 'browser_mentions') return structuredResult(await this.mentionCandidates(scope))
    if (name === 'browser_state') return structuredResult(this.state(scope))
    if (!this.accountId) throw new BrowserControlError('session_not_registered')
    if (name === 'browser_operation') return structuredResult(this.operation(scope, id(args.tool_call_id)))
    if (name === 'browser_artifact') return structuredResult(this.artifact(scope, id(args.artifact_id)))
    throw new BrowserControlError('unsupported_capability')
  }
  listConnections(): BrowserConnection[] { return structuredClone([...this.connections.values()]) }
  get stateVersion(): number { return this.revision }
  get instance(): string { return this.descriptor?.runtimeEpoch ?? '' }
  state(scope: BrowserScope): BrowserSessionState {
    if (scope.accountId !== this.accountId) return { sessionId: scope.sessionId, instance: this.instance, stateVersion: this.revision, available: false, enabled: false, tabs: [], reason: 'session_not_registered' }
    const registration = this.sessions.get(scope.sessionId)
    return { sessionId: scope.sessionId, instance: this.instance, stateVersion: this.revision, available: Boolean(registration), enabled: registration?.enabled ?? false, mode: registration?.mode, tabs: [...this.targets.values()].filter(target => target.scope.sessionId === scope.sessionId).map(target => structuredClone(target.tab)), ...(!registration ? { reason: 'session_not_registered' } : {}) }
  }
  /**
   * Hand a target to the extension and publish it, or leave nothing behind. Every
   * way a tab enters this conversation — shared, agent-opened, taken under full
   * control — settles here, so none of them can outlive its authorization.
   */
  private async activate(target: Target, request: Extract<BrowserBridgeRequest, { kind: 'grant' | 'open' }>, remember = true): Promise<BrowserTab> {
    const epoch = this.instance, tabId = target.tab.id, sessionId = target.scope.sessionId
    target.explicitOnly = !remember
    this.targets.set(tabId, target)
    if (request.kind === 'open') this.changed(sessionId)
    try {
      const result = await this.request(target, request, { timeoutMs: request.kind === 'open' ? 30_000 : 10_000 })
      if (this.instance !== epoch || !this.sessions.get(sessionId)?.enabled || this.sessions.get(sessionId)?.stopped || this.targets.get(tabId) !== target || target.controlVersion || ['revoked', 'needs_rebind'].includes(target.tab.state)) throw new BrowserControlError('session_not_registered')
      if (!result.page) throw new BrowserControlError('invalid_bridge_message')
      if (request.kind === 'open') {
        if (!result.createdTab || result.createdTab.grantId !== tabId || !Number.isSafeInteger(result.createdTab.tabId) || result.createdTab.tabId < 0) throw new BrowserControlError('invalid_bridge_message')
        target.rawTabId = result.createdTab.tabId
      }
      this.applyPage(target, result.page)
      target.tab.state = 'ready'
      if (remember) this.rememberConnection(target.scope, target.tab.connectionId)
      this.changed(sessionId)
      return structuredClone(target.tab)
    } catch (error) { this.revokeTarget(target, 'grant_failed'); this.targets.delete(tabId); throw error }
  }
  /** A tab of the agent's own: no user page behind it, and the agent may close it. */
  private async createOpenedTab(scope: BrowserScope, url: string, signal: AbortSignal, browser?: string, reference?: string): Promise<BrowserTab> {
    const localFile = new URL(url).protocol === 'file:'
    if (localFile && browser === 'external') throw new BrowserControlError('invalid_browser_url')
    const epoch = this.descriptor, connectionId = reference ? this.mentionedConnection(scope, reference) : this.openConnection(scope, localFile ? 'builtin' : browser)
    if (localFile && connectionId !== this.embedded?.connectionId) throw new BrowserControlError('invalid_browser_url')
    if (connectionId === this.embedded?.connectionId) {
      if (!this.embedded.open) throw new BrowserControlError('browser_builtin_unavailable')
      const page = await this.embedded.open(scope, url, signal)
      if (signal.aborted) throw new BrowserControlError('cancelled')
      if (this.descriptor !== epoch) throw new BrowserControlError('session_not_registered')
      const handle = this.discover(connectionId, page, scope)
      await this.attach(scope, handle, !reference)
      const target = this.target(scope, handle)
      target.tab.createdByAgent = true
      return structuredClone(target.tab)
    }
    const connection = this.runnableConnection(scope, connectionId)
    const target: Target = { scope: { ...scope }, rawTabId: -1, controlVersion: 0, tail: Promise.resolve(), queued: 0, tab: { id: randomUUID(), connectionId, title: '', url, documentVersion: '', state: 'paused', revision: 1, expiresAt: 0, tools: pageTools(connection.tools), createdByAgent: true } }
    return this.activate(target, { kind: 'open', operationId: randomUUID(), grant: this.extensionGrant(target), url, deadline: Date.now() + 30_000 }, !reference)
  }
  /** Browser choice survives context compaction and a process restart; listing alone never changes it. */
  private rememberConnection(scope: BrowserScope, connectionId: string): void {
    const connection = this.connection(connectionId)
    if (!connection) return
    try { this.storeFor(scope.accountId).writeConnection(scope.sessionId, connectionId === this.embedded?.connectionId ? { kind: 'builtin' } : { kind: 'external', installationId: connection.installationId }) }
    catch (error) { console.warn('[browser] Could not save browser choice:', error) }
  }
  private openConnection(scope: BrowserScope, browser?: string): string {
    const preference = this.storeFor(scope.accountId).readConnection(scope.sessionId)
    if (browser === 'builtin' || !browser && preference?.kind === 'builtin') {
      if (!this.embedded?.open) throw new BrowserControlError('browser_builtin_unavailable')
      return this.embedded.connectionId
    }
    if (!browser) {
      if (preference?.kind === 'external') {
        const connection = [...this.connections.values()].find(item => item.installationId === preference.installationId)
        if (!connection) throw new BrowserControlError('browser_disconnected')
        return connection.id
      }
      const owned = [...this.targets.values()].reverse().find(target => !target.explicitOnly && target.scope.sessionId === scope.sessionId && !['revoked', 'needs_rebind'].includes(target.tab.state) && this.connection(target.tab.connectionId))
      if (owned) return owned.tab.connectionId
      if (!preference && this.embedded?.open) return this.embedded.connectionId
    }
    const newest = [...this.connections.values()].sort((a, b) => b.connectedAt - a.connectedAt)[0]
    if (!newest) throw new BrowserControlError('browser_disconnected')
    return newest.id
  }
  /** Tabs are taken on first use rather than up front, so listing attaches nothing. */
  private async attach(scope: BrowserScope, tabId: string, remember = true): Promise<void> {
    if (this.targets.has(id(tabId))) return
    const entry = this.discovered.get(tabId)
    if (!entry) return // An unknown handle stays `tab_not_granted` for the model.
    if (entry.scope && (entry.scope.accountId !== scope.accountId || entry.scope.sessionId !== scope.sessionId)) throw new BrowserControlError('tab_not_granted')
    const connection = this.runnableConnection(scope, entry.connectionId)
    if ([...this.targets.values()].some(target => target.rawTabId === entry.rawTabId && target.tab.connectionId === entry.connectionId && !['revoked', 'needs_rebind'].includes(target.tab.state))) throw new BrowserControlError('tab_in_use')
    const target: Target = { scope: { ...scope }, rawTabId: entry.rawTabId, controlVersion: 0, tail: Promise.resolve(), queued: 0, tab: { id: tabId, connectionId: entry.connectionId, title: entry.title, url: entry.url, documentVersion: '', state: 'paused', revision: 1, expiresAt: 0, tools: pageTools(connection.tools) } }
    await this.activate(target, { kind: 'grant', grant: this.extensionGrant(target) }, remember)
  }
  private connection(connectionId: string): BrowserConnection | undefined {
    if (this.embedded?.connectionId === connectionId) return { id: connectionId, installationId: connectionId, browser: 'MonkeyAI built-in', version: '1', connectedAt: 0, protocol: BROWSER_PROTOCOL_VERSION, tools: this.embedded.tools }
    return this.connections.get(connectionId)
  }
  private builtinPage(scope: BrowserScope, rawTabId: number): BuiltinPageQueue {
    const key = JSON.stringify([scope.accountId, scope.sessionId, rawTabId])
    let page = this.builtinPages.get(key)
    if (!page) { page = { scope: { ...scope }, rawTabId, tail: Promise.resolve(), queued: 0 }; this.builtinPages.set(key, page) }
    return page
  }
  private builtinTarget(scope: BrowserScope, rawTabId: number): Target | undefined {
    return [...this.targets.values()].reverse().find(target => target.scope.accountId === scope.accountId && target.scope.sessionId === scope.sessionId && target.tab.connectionId === this.embedded?.connectionId && target.rawTabId === rawTabId)
  }
  private operationQueue(target: Target): Target | BuiltinPageQueue {
    return target.tab.connectionId === this.embedded?.connectionId ? this.builtinPage(target.scope, target.rawTabId) : target
  }
  /** 检索/打开和快照/输入共享同一原生页面队列；不能借无 tabId 的入口绕过暂停或接管。 */
  async withBuiltinPage<T>(scope: BrowserScope, rawTabId: number, tool: 'browser_research' | 'browser_builtin_open', signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const epoch = this.descriptor, initial = this.builtinTarget(scope, rawTabId), revision = initial?.tab.revision, controlVersion = initial?.controlVersion
    this.assertRunnable(scope, initial, tool)
    const page = this.builtinPage(scope, rawTabId)
    if (page.queued >= 16) throw new BrowserControlError('browser_busy')
    return this.enqueue(page, async () => {
      if (signal.aborted) throw new BrowserControlError('cancelled')
      if (this.descriptor !== epoch) throw new BrowserControlError('session_not_registered')
      const target = this.builtinTarget(scope, rawTabId)
      this.assertRunnable(scope, target, tool)
      if (initial && (target !== initial || target.tab.revision !== revision || target.controlVersion !== controlVersion)) throw new BrowserControlError('stale_grant')
      const abort = new AbortController(), combined = AbortSignal.any([signal, abort.signal])
      page.active = abort
      try {
        const result = await run(combined)
        if (combined.aborted) throw new BrowserControlError('cancelled')
        if (this.descriptor !== epoch) throw new BrowserControlError('session_not_registered')
        this.assertRunnable(scope, this.builtinTarget(scope, rawTabId), tool)
        return result
      } finally {
        if (page.active === abort) delete page.active
      }
    })
  }
  private request(target: Target, request: BrowserBridgeRequest, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<BrowserWireResult> {
    return this.embedded?.connectionId === target.tab.connectionId
      ? this.embedded.request(target.scope, request, options)
      : this.bridge.request(target.tab.connectionId, request, options)
  }
  private runnableConnection(scope: BrowserScope, connectionId: string): BrowserConnection {
    const registration = this.registered(scope)
    if (!registration.enabled || registration.stopped) throw new BrowserControlError('browser_tools_disabled')
    const connection = this.connection(connectionId)
    if (!connection) throw new BrowserControlError('browser_disconnected')
    return connection
  }
  /** 每次成功枚举只清理同一来源已消失的页面，不能靠总页数淘汰在线引用。 */
  private discoveryIndex(connectionId: string, scope?: BrowserScope) {
    const index = new Map<number, string>()
    for (const [handle, entry] of this.discovered) if (entry.connectionId === connectionId && entry.scope?.accountId === scope?.accountId && entry.scope?.sessionId === scope?.sessionId) index.set(entry.rawTabId, handle)
    return index
  }
  private discover(connectionId: string, item: BrowserListedTab, scope?: BrowserScope, index = this.discoveryIndex(connectionId, scope)): string {
    const previous = index.get(item.tabId)
    if (previous) {
      const entry = this.discovered.get(previous)!
      // A live target would keep this tab out of the listing, so a handle that
      // still has one was released: taking the tab again has to be a new grant.
      if (!this.targets.has(previous)) { entry.url = item.url; entry.title = item.title; return previous }
      this.discovered.delete(previous)
    }
    const handle = randomUUID()
    index.set(item.tabId, handle)
    this.discovered.set(handle, { connectionId, rawTabId: item.tabId, url: item.url, title: item.title, ...(scope ? { scope: { ...scope } } : {}) })
    return handle
  }
  private async listedExternal(connectionId: string): Promise<BrowserListedTab[]> {
    const tabs: BrowserListedTab[] = []
    let afterTabId: number | undefined
    for (;;) {
      const { data, nextTabId }: BrowserWireResult = await this.bridge.request(connectionId, afterTabId === undefined ? { kind: 'list' } : { kind: 'list', afterTabId }, { timeoutMs: 5000 })
      if (!Array.isArray(data)) throw new BrowserControlError('invalid_bridge_message')
      for (const item of data) tabs.push(item)
      if (nextTabId === undefined) return tabs // 老扩展的单页应答仍有效。
      if (!Number.isSafeInteger(nextTabId) || nextTabId <= (afterTabId ?? -1) || data.at(-1)?.tabId !== nextTabId || tabs.length > 65536) throw new BrowserControlError('invalid_bridge_message')
      afterTabId = nextTabId
    }
  }
  private reconcileDiscovery(connectionId: string, tabs: BrowserListedTab[], scope?: BrowserScope) {
    const index = this.discoveryIndex(connectionId, scope)
    const live = new Set(tabs.map(item => item?.tabId))
    for (const [raw, handle] of index) if (!live.has(raw)) { this.discovered.delete(handle); index.delete(raw) }
    return index
  }
  /** What browser_tabs reports: every web tab this conversation could take, minus
   * the ones another conversation is already driving. */
  private async visibleTabs(scope: BrowserScope, freshOnly = false, onlyConnection?: string): Promise<BrowserTab[]> {
    const epoch = this.descriptor
    const fresh = new Set<string>()
    const own = this.state(scope).tabs
    const held = new Set([...this.targets.values()].filter(target => !['revoked', 'needs_rebind'].includes(target.tab.state)).map(target => target.tab.connectionId + '/' + target.rawTabId))
    const listed: BrowserTab[] = []
    for (const connection of this.connections.values()) {
      if (onlyConnection && connection.id !== onlyConnection) continue
      let tabs: BrowserListedTab[]
      // A browser that cannot answer still leaves the already attached tabs usable.
      try { tabs = await this.listedExternal(connection.id) }
      catch { continue }
      if (this.descriptor !== epoch || this.connections.get(connection.id) !== connection) continue
      const index = this.reconcileDiscovery(connection.id, tabs)
      for (const item of tabs) {
        if (!item || !Number.isSafeInteger(item.tabId) || item.tabId < 0 || typeof item.url !== 'string' || item.url.length > BROWSER_URL_LIMIT || typeof item.title !== 'string') continue
        try { browserOrigin(item.url) } catch { continue }
        if (held.has(connection.id + '/' + item.tabId)) {
          if (freshOnly) {
            const tab = own.find(tab => tab.connectionId === connection.id && this.targets.get(tab.id)?.rawTabId === item.tabId && !['needs_rebind', 'revoked'].includes(tab.state))
            if (tab) { Object.assign(tab, { title: item.title.slice(0, 1024), url: item.url }); fresh.add(tab.id) }
          }
          continue
        }
        const safe = { tabId: item.tabId, url: item.url, title: item.title.slice(0, 1024), active: item.active === true, windowId: Number.isSafeInteger(item.windowId) ? item.windowId : -1 }
        // revision 0 and no expiry: nothing is attached until the model uses it.
        listed.push({ id: this.discover(connection.id, safe, undefined, index), connectionId: connection.id, title: safe.title, url: safe.url, active: safe.active, documentVersion: '', state: 'ready', revision: 0, expiresAt: 0, tools: pageTools(connection.tools) })
      }
    }
    if (this.embedded && (!onlyConnection || onlyConnection === this.embedded.connectionId)) {
      const tabs = await this.embedded.list(scope)
      if (this.descriptor !== epoch || !this.sessions.has(scope.sessionId)) throw new BrowserControlError('session_not_registered')
      const index = this.reconcileDiscovery(this.embedded.connectionId, tabs, scope)
      for (const item of tabs) {
        if (held.has(this.embedded.connectionId + '/' + item.tabId)) {
          const target = [...this.targets.values()].find(target => target.tab.connectionId === this.embedded!.connectionId && target.rawTabId === item.tabId && !['revoked', 'needs_rebind'].includes(target.tab.state))
          const tab = own.find(tab => tab.id === target?.tab.id)
          if (tab) { Object.assign(tab, { active: item.active, url: item.url, title: item.title }); fresh.add(tab.id) }
          continue
        }
        listed.push({ id: this.discover(this.embedded.connectionId, item, scope, index), connectionId: this.embedded.connectionId, title: item.title, url: item.url, active: item.active, documentVersion: '', state: 'ready', revision: 0, expiresAt: 0, tools: pageTools(this.embedded.tools) })
      }
    }
    return [...own.filter(tab => (!onlyConnection || tab.connectionId === onlyConnection) && (!freshOnly || fresh.has(tab.id))), ...listed]
  }
  private mentionKey(scope: BrowserScope, connectionId: string, tab?: Pick<BrowserTab, 'id' | 'title' | 'url'>): string {
    const digest = createHash('sha256').update(JSON.stringify([this.instance, scope.accountId, scope.sessionId, connectionId, tab?.id, tab?.title, tab?.url])).digest('base64url').slice(0, 22)
    return (tab ? 'tab_' : 'br_') + digest
  }
  private mentionConnections(): BrowserConnection[] {
    return [...(this.embedded ? [this.connection(this.embedded.connectionId)!] : []), ...this.connections.values()]
  }
  private mentionedConnection(scope: BrowserScope, reference: string): string {
    const match = this.mentionConnections().find(c => this.mentionKey(scope, c.id) === reference)
    if (!match) throw new BrowserControlError('browser_mention_unavailable')
    return match.id
  }
  async mentionCandidates(scope: BrowserScope): Promise<BrowserMention[]> {
    this.assertRunnable(scope, undefined, 'browser_tabs')
    const epoch = this.descriptor
    const tabs = await this.visibleTabs(scope, true)
    this.assertRunnable(scope, undefined, 'browser_tabs')
    if (this.descriptor !== epoch) throw new BrowserControlError('browser_mention_unavailable')
    return this.mentionConnections().flatMap(c => {
      const builtin = c.id === this.embedded?.connectionId
      const duplicate = !builtin && [...this.connections.values()].filter(other => other.browser === c.browser).length > 1
      const browser = duplicate ? c.browser + ' · ' + c.installationId.slice(-6) : c.browser
      const base = { browser, builtin, title: '', site: '' }
      const pages = tabs.filter(tab => tab.connectionId === c.id).map(tab => {
        const url = new URL(tab.url)
        // 查询串和片段可能带凭据；展示路径不参与身份校验。
        const path = url.pathname.length > 84 ? '…' + url.pathname.slice(-83) : url.pathname
        return { tab, site: url.host, location: (url.host + path), reference: this.mentionKey(scope, c.id, tab) }
      })
      const counts = new Map<string, number>()
      for (const { tab, location } of pages) for (const key of [JSON.stringify([tab.title]), JSON.stringify([tab.title, location])]) counts.set(key, (counts.get(key) ?? 0) + 1)
      return [{ ...base, kind: 'browser' as const, reference: this.mentionKey(scope, c.id) }, ...pages.map(({ tab, site, location, reference }) => {
        const sameTitle = counts.get(JSON.stringify([tab.title]))! > 1
        const samePath = counts.get(JSON.stringify([tab.title, location]))! > 1
        const number = this.targets.get(tab.id)?.rawTabId ?? this.discovered.get(tab.id)?.rawTabId
        const detail = sameTitle ? location + (samePath ? ' · #' + (number ?? reference.slice(-6)) : '') : undefined
        return { ...base, kind: 'tab' as const, title: tab.title, site, detail, reference }
      })]
    })
  }
  private target(scope: BrowserScope, tabId: string): Target {
    this.registered(scope)
    const target = this.targets.get(id(tabId))
    if (!target || target.scope.accountId !== scope.accountId || target.scope.sessionId !== scope.sessionId) throw new BrowserControlError('tab_not_granted')
    return target
  }
  async prepareUploads(scope: BrowserScope, tabId: string, paths: string[]) {
    const target = this.target(scope, tabId), epoch = this.descriptor, revision = target.tab.revision
    if (!target.tab.tools?.includes('browser_upload')) throw new BrowserControlError('unsupported_capability')
    const current = () => {
      this.registered(scope)
      if (this.descriptor !== epoch || this.targets.get(tabId) !== target || target.tab.revision !== revision || ['revoked', 'needs_rebind'].includes(target.tab.state)) throw new BrowserControlError('upload_not_granted')
    }
    current()
    const result = await this.storeFor(scope.accountId).uploads.stage(scope.sessionId, tabId, paths, current)
    target.tab.uploads = this.storeFor(scope.accountId).uploads.list(scope.sessionId, tabId)
    this.changed(scope.sessionId)
    return result
  }
  async control(scope: BrowserScope, tabId: string, action: 'pause' | 'takeOver' | 'resume' | 'revoke' | 'focus' | 'resolveUnknown', operationId?: string, grantRevision?: number): Promise<void> {
    const target = this.target(scope, tabId)
    if (action === 'revoke') { this.revokeTarget(target, 'user_revoked'); return }
    if (action === 'focus') { await this.request(target, { kind: 'focus', grantId: target.tab.id }); return }
    if (action === 'pause' || action === 'takeOver') {
      target.userPaused = true
      delete target.recoverySnapshot
      target.controlVersion++
      if (target.tab.state !== 'outcome_unknown') { target.tab.state = action === 'pause' ? 'paused' : 'user_control'; target.tab.reason = action === 'pause' ? 'user_paused' : 'user_control' }
      target.active?.abort()
      if (target.tab.connectionId === this.embedded?.connectionId) this.builtinPage(scope, target.rawTabId).active?.abort()
      this.changed(scope.sessionId)
      await this.request(target, { kind: 'pause', grantId: target.tab.id }).catch(() => {})
      return
    }
    if (target.active || target.tab.connectionId === this.embedded?.connectionId && this.builtinPage(scope, target.rawTabId).active) throw new BrowserControlError('tab_busy')
    if (target.tab.state === 'outcome_unknown' && (action !== 'resolveUnknown' || target.tab.unknownOperationId !== operationId || target.tab.revision !== grantRevision)) throw new BrowserControlError('outcome_unknown')
    if (['revoked', 'needs_rebind'].includes(target.tab.state)) throw new BrowserControlError('tab_not_granted')
    const registration = this.registered(scope)
    if (!registration.enabled || registration.mode === 'plan' || registration.stopped) throw new BrowserControlError('browser_tools_disabled')
    const epoch = this.descriptor, controlVersion = ++target.controlVersion
    target.tab.revision++
    target.tab.expiresAt = 0
    const result = await this.request(target, { kind: 'resume', grant: this.extensionGrant(target) })
    if (this.descriptor !== epoch || this.targets.get(tabId) !== target || target.controlVersion !== controlVersion || !this.sessions.get(scope.sessionId)?.enabled || this.sessions.get(scope.sessionId)?.stopped || ['revoked', 'needs_rebind'].includes(target.tab.state)) throw new BrowserControlError('stale_grant')
    if (!result.page) throw new BrowserControlError('invalid_bridge_message')
    this.applyPage(target, result.page)
    target.tab.state = 'ready'; delete target.tab.reason; delete target.tab.unknownOperationId; delete target.userPaused
    this.changed(scope.sessionId)
  }
  revokeSession(sessionId: string, remove = false): void {
    id(sessionId)
    this.sessions.delete(sessionId)
    for (const [handle, entry] of this.discovered) if (entry.scope?.sessionId === sessionId || this.targets.get(handle)?.scope.sessionId === sessionId) this.discovered.delete(handle)
    for (const [tabId, target] of this.targets) if (target.scope.sessionId === sessionId) { this.revokeTarget(target, 'session_closed'); this.targets.delete(tabId) }
    for (const [key, page] of this.builtinPages) if (page.scope.sessionId === sessionId) { page.active?.abort(); this.builtinPages.delete(key) }
    if (remove && this.accountId) this.storeFor(this.accountId).remove(sessionId)
    this.changed(sessionId)
  }
  private extensionGrant(target: Target): BrowserExtensionGrant { return { id: target.tab.id, tabId: target.rawTabId, revision: target.tab.revision, expiresAt: target.tab.expiresAt } }
  private revokeTarget(target: Target, reason: string): void {
    target.controlVersion++
    target.tab.state = 'revoked'; target.tab.reason = reason; target.tab.revision++
    target.active?.abort()
    if (target.tab.connectionId === this.embedded?.connectionId) this.builtinPage(target.scope, target.rawTabId).active?.abort()
    this.storeFor(target.scope.accountId).uploads.forget(target.scope.sessionId, target.tab.id)
    target.tab.uploads = []
    void this.request(target, { kind: 'revoke', grantId: target.tab.id }, { timeoutMs: 1500 }).catch(() => {})
    this.changed(target.scope.sessionId)
  }
  private applyPage(target: Target, value: BrowserPage): void {
    // 文件只来自已安装目录守卫的内置宿主，扩展回执仍严格限于网页。
    Object.assign(target.tab, publicPage(value, target.tab.connectionId === this.embedded?.connectionId))
  }
  private async onEvent(connectionId: string, event: BrowserExtensionEvent): Promise<void> {
    if (!event || typeof event !== 'object') throw new BrowserControlError('invalid_bridge_message')
    if (event.kind === 'hello') {
      if (this.connections.has(connectionId) || typeof event.browser !== 'string' || typeof event.version !== 'string') throw new BrowserControlError('invalid_bridge_message')
      const protocol = negotiateBrowserProtocol(event.protocol, event.minProtocol), tools = browserCapabilities(event.tools)
      this.connections.set(connectionId, { id: connectionId, installationId: id(event.installationId), browser: event.browser.slice(0, 80), version: event.version.slice(0, 80), connectedAt: Date.now(), protocol, tools })
      this.bridge.welcome(connectionId, tools, { locale: this.locale }); this.changed(); return
    }
    if (!this.connection(connectionId)) throw new BrowserControlError('browser_disconnected')
    const target = this.targets.get(event.grantId)
    if (!target || target.tab.connectionId !== connectionId) return
    if (['revoked', 'needs_rebind'].includes(target.tab.state)) return
    if (event.kind === 'download') {
      const download = event.download
      if (!download || !BROWSER_ID.test(download.id) || typeof download.name !== 'string' || !['in_progress', 'complete', 'interrupted'].includes(download.state) || !Number.isFinite(download.receivedBytes) || !Number.isFinite(download.totalBytes)) throw new BrowserControlError('invalid_bridge_message')
      const downloads = target.tab.downloads ??= []
      const index = downloads.findIndex(item => item.id === download.id)
      const safe = { ...download, name: download.name.slice(0, 255), path: download.path?.slice(0, 8192), error: download.error?.slice(0, 128) }
      if (index >= 0) downloads[index] = safe
      else if (downloads.length < 128) downloads.push(safe)
    } else if (event.kind === 'dialog') {
      if (event.dialog && (!BROWSER_ID.test(event.dialog.id) || !['alert', 'confirm', 'prompt', 'beforeunload'].includes(event.dialog.type) || typeof event.dialog.message !== 'string' || event.dialog.message.length > 4096)) throw new BrowserControlError('invalid_bridge_message')
      target.tab.dialog = event.dialog && { id: event.dialog.id, type: event.dialog.type, message: event.dialog.message, defaultPrompt: event.dialog.defaultPrompt?.slice(0, 1024) }
    } else if (event.kind === 'paused') {
      if (event.reason === 'user_paused' || event.reason === 'user_control') target.userPaused = true
      if (event.reason !== 'outcome_unknown') delete target.recoverySnapshot
      target.controlVersion++
      if (target.tab.state !== 'outcome_unknown') target.tab.state = event.reason === 'user_control' ? 'user_control' : 'paused'
      target.tab.reason = String(event.reason).slice(0, 80)
      if (event.reason !== 'outcome_unknown') {
        target.active?.abort()
        if (target.tab.connectionId === this.embedded?.connectionId) this.builtinPage(target.scope, target.rawTabId).active?.abort()
      }
    } else if (event.kind === 'tab') {
      if (event.page) { try { this.applyPage(target, event.page) } catch { /* Keep the authorization boundary paused. */ } }
      else { target.controlVersion++; target.tab.state = 'needs_rebind'; target.tab.reason = String(event.reason).slice(0, 80); target.active?.abort(event.reason === 'tab_closed' ? CLOSED_DURING_READ : undefined); if (target.tab.connectionId === this.embedded?.connectionId) this.builtinPage(target.scope, target.rawTabId).active?.abort(); this.storeFor(target.scope.accountId).uploads.forget(target.scope.sessionId, target.tab.id); target.tab.uploads = [] }
    }
    this.changed(target.scope.sessionId)
  }
  private disconnected(connectionId: string): void {
    this.connections.delete(connectionId)
    for (const [handle, entry] of this.discovered) if (entry.connectionId === connectionId) this.discovered.delete(handle)
    for (const target of this.targets.values()) if (target.tab.connectionId === connectionId && target.tab.state !== 'revoked') { target.controlVersion++; target.tab.state = 'needs_rebind'; target.tab.reason = 'browser_disconnected'; target.active?.abort(); this.storeFor(target.scope.accountId).uploads.forget(target.scope.sessionId, target.tab.id); target.tab.uploads = [] }
    this.changed()
  }
  private changed(sessionId?: string): void {
    this.revision++
    this.emit('changed', sessionId)
    this.ui.notify(BROWSER_UI_CHANGED, sessionId ? { sessionId } : {})
  }
  private assertRunnable(scope: BrowserScope, target: Target | undefined, name: BrowserToolName): BrowserSessionRegistration {
    const registration = this.registered(scope)
    const desktopOnly = ['browser_research', 'browser_builtin_open', 'browser_recover'].includes(name)
    if (!registration.enabled || registration.mode === 'plan' && browserToolAccess(name) === 'interact' || !desktopOnly && !registration.tools.includes(name)) throw new BrowserControlError('browser_tools_disabled')
    if (registration.stopped) throw new BrowserControlError('cancelled')
    if (name === 'browser_screenshot' && !registration.supportsImages) throw new BrowserControlError('model_vision_unavailable')
    if (!target) return registration
    if (target.userPaused) throw new BrowserControlError(target.tab.state === 'user_control' ? 'user_control' : 'paused')
    if (target.tab.expiresAt > 0 && target.tab.expiresAt <= Date.now()) throw new BrowserControlError('grant_expired')
    if (!this.connection(target.tab.connectionId) || ['revoked', 'needs_rebind'].includes(target.tab.state)) throw new BrowserControlError('browser_disconnected')
    if (!desktopOnly && !this.connection(target.tab.connectionId)!.tools.includes(name)) throw new BrowserControlError('unsupported_capability')
    const recovering = name === 'browser_recover' || name === 'browser_handle_dialog' && target.tab.dialog
    if (!recovering && (desktopOnly || browserToolAccess(name) === 'interact') && target.tab.state === 'outcome_unknown') throw new BrowserControlError('outcome_unknown')
    if (['paused', 'user_control'].includes(target.tab.state)) throw new BrowserControlError(target.tab.state)
    return registration
  }
  private async call(rawName: string, input: unknown, meta: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult> {
    const operationId = randomUUID()
    let rejected: { store: BrowserOperationStore; record: BrowserOperationRecord } | undefined
    let failedTarget: Target | undefined
    try {
      const { name, args } = parseBrowserTool(rawName, input, true)
      const sessionId = id(meta.session_id), toolCallId = id(meta.tool_call_id)
      // Only engine-supplied lineage may borrow a parent's grant. An explicitly
      // registered session keeps its own policy, including disabled access.
      const scope = { accountId: this.accountId ?? '', sessionId: !this.sessions.has(sessionId) && meta.parent_session_id !== undefined ? id(meta.parent_session_id) : sessionId }
      const registration = this.registered(scope)
      const checkReplay = () => { if (name === 'browser_screenshot' && !registration.supportsImages) throw new BrowserControlError('model_vision_unavailable') }
      const epoch = this.descriptor!, store = this.storeFor(scope.accountId)
      const hash = createHash('sha256').update(JSON.stringify([name, Object.entries(args).sort(([a], [b]) => a.localeCompare(b))])).digest('hex')
      const key = `${epoch.runtimeEpoch}/${epoch.engineGeneration}/${sessionId}/${toolCallId}`
      const executing = this.executing.get(key)
      if (executing) { checkReplay(); if (executing.hash !== hash) throw new BrowserControlError('operation_conflict'); return executing.task }
      const previous = store.get(sessionId, toolCallId)
      if (previous) {
        checkReplay()
        if (previous.hash !== hash) throw new BrowserControlError('operation_conflict')
        const result = structuredClone(previous.operation)
        const artifact = result.artifacts?.[0]
        if (artifact && result.outcome === 'succeeded' && (name === 'browser_snapshot' || name === 'browser_screenshot')) {
          const saved = store.readArtifact(sessionId, artifact.id)
          if (saved.kind === 'snapshot') { result.data = JSON.parse(Buffer.from(saved.data, 'base64').toString('utf8')); return this.encode(result) }
          return this.encode(result, { image: { data: saved.data, mimeType: saved.mimeType } })
        }
        return this.encode(result)
      }
      const operation: BrowserOperation = { operationId, sessionId, toolCallId, tool: name, ...(typeof args.tabId === 'string' ? { tabId: args.tabId } : {}), input: Object.fromEntries(Object.entries(args).map(([key, value]) => [key, ['text', 'promptText', 'expression'].includes(key) ? { length: String(value).length } : value])), startedAt: Date.now(), outcome: 'unknown' }
      const record: BrowserOperationRecord = { operation, hash, epoch: epoch.runtimeEpoch, generation: epoch.engineGeneration }
      rejected = { store, record }
      // Host-only built-in browser tools and browser_open_tab do not attach to an extension tab.
      const opening = name === 'browser_open_tab', researching = name === 'browser_research', openingBuiltin = name === 'browser_builtin_open'
      const builtinOnly = researching || openingBuiltin
      const explicitTab = typeof args.tabId === 'string' && args.tabId.startsWith('tab_') ? args.tabId : undefined
      if (explicitTab) {
        this.assertRunnable(scope, undefined, name)
        this.assertRunnable(scope, undefined, 'browser_tabs')
        const tab = (await this.visibleTabs(scope, true)).find(t => this.mentionKey(scope, t.connectionId, t) === explicitTab)
        if (!tab || this.descriptor !== epoch) throw new BrowserControlError('browser_mention_unavailable')
        args.tabId = tab.id
      }
      if (name !== 'browser_tabs' && !opening && !builtinOnly) await this.attach(scope, String(args.tabId), !explicitTab)
      const target = name === 'browser_tabs' || opening || builtinOnly ? undefined : this.target(scope, String(args.tabId))
      failedTarget = target
      if (explicitTab && target && this.mentionKey(scope, target.tab.connectionId, target.tab) !== explicitTab) throw new BrowserControlError('browser_mention_unavailable')
      if (name === 'browser_navigate' && target?.tab.connectionId !== this.embedded?.connectionId) browserOrigin(String(args.url))
      operation.grantRevision = target?.tab.revision
      this.assertRunnable(scope, target, name)
      if (args.frameId !== undefined && !this.connection(target!.tab.connectionId)?.tools.includes('browser_frames')) throw new BrowserControlError('unsupported_capability')
      if (target && this.operationQueue(target).queued >= 16) throw new BrowserControlError('browser_busy')
      const timeout = ['browser_navigate', 'browser_open_tab', 'browser_research', 'browser_builtin_open'].includes(name) ? 30_000 : name === 'browser_wait' ? Number(args.timeoutMs ?? 10_000) : 10_000
      const deadline = Date.now() + timeout
      const run = async () => {
        let dispatched = false
        let upload: BrowserUploadLease | undefined
        let childGrantId: string | undefined
        const abort = new AbortController()
        const combined = AbortSignal.any([signal, abort.signal])
        try {
          if (combined.aborted) throw new BrowserControlError('cancelled')
          if (Date.now() >= deadline) throw new BrowserControlError('operation_timeout')
          if (this.descriptor !== epoch) throw new BrowserControlError('session_not_registered')
          this.assertRunnable(scope, target, name)
          if (target && operation.grantRevision !== target.tab.revision) throw new BrowserControlError('stale_grant')
          store.save(record)
          if (researching) {
            dispatched = true
            if (!this.research) throw new BrowserControlError('browser_research_unavailable')
            operation.data = await this.research(scope, args.queries as string[], combined, args.engine as BrowserSearchEngine | undefined)
            operation.outcome = 'succeeded'; operation.endedAt = Date.now()
            store.save(record)
            return this.encode(operation)
          }
          if (openingBuiltin) {
            dispatched = true
            if (!this.builtinOpen) throw new BrowserControlError('browser_builtin_unavailable')
            const { rawTabId, ...page } = await this.builtinOpen(scope, String(args.url), combined)
            operation.data = page
            if (page.truncated && rawTabId !== undefined && this.embedded) {
              const tabs = await this.visibleTabs(scope, true, this.embedded.connectionId)
              const tab = tabs.find(item => item.url === page.url && (this.targets.get(item.id)?.rawTabId ?? this.discovered.get(item.id)?.rawTabId) === rawTabId)
              if (tab) operation.data = { ...page, tabId: tab.id }
              else throw new BrowserControlError('page_text_changed', 'The original page is unavailable. Restart from the original URL; do not substitute another tab.')
            }
            if (this.embedded) this.rememberConnection(scope, this.embedded.connectionId)
            operation.outcome = 'succeeded'; operation.endedAt = Date.now()
            store.save(record)
            return this.encode(operation)
          }
          if (opening) {
            dispatched = true
            const tab = await this.createOpenedTab(scope, String(args.url), combined, args.browser as string | undefined, args.reference as string | undefined)
            operation.tabId = tab.id
            operation.page = { url: tab.url, title: tab.title, documentVersion: tab.documentVersion }
            operation.outcome = 'succeeded'; operation.endedAt = Date.now()
            operation.data = { tab }
            store.save(record)
            return this.encode(operation)
          }
          if (!target) { operation.data = await this.visibleTabs(scope, Boolean(args.reference), args.reference ? this.mentionedConnection(scope, String(args.reference)) : undefined); operation.outcome = 'succeeded'; operation.endedAt = Date.now(); store.save(record); return this.encode(operation) }
          if (name === 'browser_upload_files') {
            operation.outcome = 'succeeded'; operation.endedAt = Date.now()
            operation.data = this.storeFor(scope.accountId).uploads.list(scope.sessionId, target.tab.id)
            store.save(record); return this.encode(operation)
          }
          if (name === 'browser_recover') {
            const observed = target.recoverySnapshot
            if (target.tab.state !== 'outcome_unknown' || !observed || observed.id !== args.snapshotId || (args.operationId !== undefined && observed.operationId !== args.operationId) || observed.revision !== target.tab.revision) throw new BrowserControlError('stale_ref')
            await this.control(scope, target.tab.id, 'resolveUnknown', observed.operationId, observed.revision)
            delete target.recoverySnapshot
            operation.outcome = 'succeeded'; operation.endedAt = Date.now(); operation.data = { resumed: true, replayed: false, next: 'Take a new browser_snapshot before interacting.' }
            store.save(record); return this.encode(operation)
          }
          if (name === 'browser_upload') {
            const current = () => {
              if (combined.aborted) throw new BrowserControlError('cancelled')
              if (this.descriptor !== epoch || operation.grantRevision !== target.tab.revision) throw new BrowserControlError('stale_grant')
              this.assertRunnable(scope, target, name)
            }
            upload = args.paths ? await store.uploads.acquirePaths(scope.sessionId, target.tab.id, args.paths as string[], current) : await store.uploads.acquire(scope.sessionId, target.tab.id, args.fileIds as string[])
          }
          const files = upload?.files
          if (combined.aborted) throw new BrowserControlError('cancelled')
          if (Date.now() >= deadline) throw new BrowserControlError('operation_timeout')
          if (operation.grantRevision !== target.tab.revision) throw new BrowserControlError('stale_grant')
          this.assertRunnable(scope, target, name)
          if (explicitTab && this.mentionKey(scope, target.tab.connectionId, target.tab) !== explicitTab) throw new BrowserControlError('browser_mention_unavailable')
          target.active = abort
          target.activeTool = name
          target.tab.expiresAt = 0
          if (target.tab.state !== 'outcome_unknown') target.tab.state = 'running'
          this.changed(scope.sessionId)
          dispatched = true
          // Filter on the host so existing extensions still receive their original list request.
          const wireArgs = name === 'browser_list_downloads' ? { tabId: args.tabId } : args
          const result = await this.request(target, { kind: 'execute', operationId, grantId: target.tab.id, revision: target.tab.revision, tool: name, args: wireArgs, deadline, expiresAt: target.tab.expiresAt, ...(files ? { files } : {}) }, { signal: combined, timeoutMs: Math.max(1, deadline - Date.now()) })
          upload?.retain()
          if (!result.page) throw new BrowserControlError('invalid_bridge_message', '', browserToolAccess(name) === 'interact')
          this.applyPage(target, result.page)
          if (name === 'browser_read' && target.tab.connectionId !== this.embedded?.connectionId && result.data && typeof result.data === 'object' && 'truncated' in result.data && result.data.truncated === true && (!('textVersion' in result.data) || !result.data.textVersion)) {
            throw new BrowserControlError('browser_extension_update_required', '请更新浏览器扩展后，从原网址重新读取长文。当前扩展不支持安全续读，重复读取第一页不会解决问题。')
          }
          if (name === 'browser_read' && args.textVersion && (!result.data || typeof result.data !== 'object' || !('textVersion' in result.data) || result.data.textVersion !== args.textVersion)) {
            throw new BrowserControlError('page_text_changed', 'The original page changed or is unavailable. Discard partial text and restart from the original URL; do not substitute another tab.')
          }
          if (!explicitTab) this.rememberConnection(scope, target.tab.connectionId)
          if (name === 'browser_close_tab') this.revokeTarget(target, 'tab_closed')
          if (name === 'browser_handle_dialog') delete target.recoverySnapshot
          if (name === 'browser_list_downloads' && Array.isArray(result.data)) {
            target.tab.downloads = result.data
            if (args.downloadId !== undefined) result.data = result.data.filter(item => item?.id === args.downloadId)
          }
          if (name === 'browser_download' && result.data && typeof result.data === 'object' && 'id' in result.data) {
            const download = result.data as NonNullable<BrowserTab['downloads']>[number]
            target.tab.downloads = [...(target.tab.downloads ?? []).filter(item => item.id !== download.id), download]
          }
          if (name === 'browser_snapshot' && target.tab.state === 'outcome_unknown' && target.tab.unknownOperationId) {
            const snapshot = result.data as { snapshotId?: unknown }
            if (typeof snapshot?.snapshotId === 'string') {
              target.recoverySnapshot = { id: snapshot.snapshotId, operationId: target.tab.unknownOperationId, revision: target.tab.revision }
              result.data = { ...snapshot, unknownOperationId: target.tab.unknownOperationId }
            }
          }
          operation.page = publicPage(result.page, target.tab.connectionId === this.embedded?.connectionId)
          operation.artifacts = store.saveArtifacts(sessionId, name, result)
          operation.outcome = 'succeeded'; operation.endedAt = Date.now()
          operation.data = name === 'browser_snapshot' ? { snapshotId: (result.data as { snapshotId?: string })?.snapshotId, artifactId: operation.artifacts[0]?.id } : result.data
          store.save(record)
          return this.encode({ ...operation, data: result.data }, result)
        } catch (error) {
          if (childGrantId && target) void this.request(target, { kind: 'revoke', grantId: childGrantId }, { timeoutMs: 1500 }).catch(() => {})
          const failure = error instanceof BrowserControlError ? error : new BrowserControlError('browser_operation_failed', error instanceof Error ? error.message : 'browser_operation_failed', dispatched)
          const uncertain = dispatched && browserToolAccess(name) === 'interact' && failure.uncertain
          if (uncertain) upload?.retain()
          const lostContinuation = name === 'browser_read' && args.textVersion && failure.code === 'cancelled' && combined.reason === CLOSED_DURING_READ
          const code = lostContinuation ? 'page_text_changed' : uncertain ? 'outcome_unknown' : failure.code
          operation.outcome = uncertain ? 'unknown' : code === 'cancelled' ? 'cancelled' : 'failed'
          const key = browserRecoveryKey(code, operation)
          operation.error = { code, message: lostContinuation ? code : failure.message || code, recovery: ((lostContinuation || key !== code) && RECOVERY[key]) || failure.recovery || RECOVERY[code] || failure.message || code }
          operation.endedAt = Date.now()
          if (uncertain && target && target.tab.state !== 'revoked') { delete target.recoverySnapshot; target.tab.state = 'outcome_unknown'; target.tab.unknownOperationId = operationId; target.tab.reason = failure.code }
          if (code === 'outcome_unknown' && target) operation.unknownOperationId = target.tab.unknownOperationId
          try { store.save(record) } catch { /* Keep the durable intent unknown if recording failed. */ }
          return this.encode(operation)
        } finally {
          await upload?.release().catch(() => this.emit('connectionError', 'upload_cleanup_failed'))
          if (target) { if (target.active === abort) { delete target.active; delete target.activeTool }; if (target.tab.state === 'running') target.tab.state = 'ready'; this.changed(scope.sessionId) }
        }
      }
      const task = target ? this.enqueue(this.operationQueue(target), run) : run()
      this.executing.set(key, { hash, task })
      try { return await task } finally { this.executing.delete(key) }
    } catch (error) {
      const code = error instanceof BrowserControlError ? error.code : 'browser_operation_failed'
      const result: BrowserResult = { operationId, outcome: 'failed', ...(code === 'outcome_unknown' && failedTarget ? { tabId: failedTarget.tab.id, unknownOperationId: failedTarget.tab.unknownOperationId } : {}), error: { code, message: code, recovery: RECOVERY[code] ?? 'Check browser control permissions and connection status.' } }
      if (code === 'text_version_required' && error instanceof BrowserControlError) result.error!.recovery = error.recovery
      const key = browserRecoveryKey(code, rejected?.record.operation)
      if (key !== code) result.error!.recovery = RECOVERY[key]
      if (rejected) {
        Object.assign(rejected.record.operation, result, { endedAt: Date.now() })
        try { rejected.store.save(rejected.record) } catch { /* A retired/deleted session cannot be recreated by a late denial. */ }
      }
      return this.encode(result)
    }
  }
  private enqueue<T>(target: { tail: Promise<void>; queued: number }, run: () => Promise<T>): Promise<T> {
    target.queued++
    const task = target.tail.then(run, run).finally(() => { target.queued-- })
    target.tail = task.then(() => {}, () => {})
    return task
  }
  private encode(result: BrowserResult, wire?: BrowserWireResult): CallToolResult {
    const { operationId, tabId, unknownOperationId, outcome, page, artifacts, data, error } = result
    const value = { operationId, tabId, unknownOperationId, outcome, page, artifacts, data, error }
    const content: CallToolResult['content'] = [{ type: 'text', text: JSON.stringify(value) }]
    if (wire?.image) content.push({ type: 'image', mimeType: wire.image.mimeType, data: wire.image.data })
    return { content, structuredContent: value, isError: result.outcome !== 'succeeded' }
  }
  operation(scope: BrowserScope, toolCallId: string): BrowserOperation | null { if (scope.accountId !== this.accountId) throw new BrowserControlError('session_not_registered'); return this.storeFor(scope.accountId).get(scope.sessionId, toolCallId)?.operation ?? null }
  artifact(scope: BrowserScope, artifactId: string) { if (scope.accountId !== this.accountId) throw new BrowserControlError('session_not_registered'); return this.storeFor(scope.accountId).readArtifact(scope.sessionId, artifactId) }
  async close(): Promise<void> { clearInterval(this.expiry); this.runtimeClosed(); await this.mcp.close() }
}
