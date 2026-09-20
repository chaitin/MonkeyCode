import { BROWSER_MCP_NAME, BROWSER_TOOL_NAMES, type BrowserRuntimeHost, type BrowserSessionRegistration } from '@monkeyai/protocol/browser'
import type { ResourcePreferences } from '@monkeyai/protocol'
import type { Engine, EngineResourceConfig, PermissionMode } from '../engines/types.ts'
import type { LiveSession } from './live-session.ts'

/** Host credentials only decorate transient engine configuration, never local MCP files or public catalogs. */
export class HostResources {
  private host: BrowserRuntimeHost | undefined
  private engine: Engine
  private registrations = new Map<string, BrowserSessionRegistration>()
  private uncertain = new Set<string>()
  private resetting: Promise<void> | null = null
  private conflict = false
  private resetFailed = false
  private log: (line: string) => void
  constructor(host: BrowserRuntimeHost | undefined, engine: Engine, log: (line: string) => void) { this.host = host; this.engine = engine; this.log = log }
  get revision(): number { return this.host?.descriptor()?.revision ?? 0 }
  async ready(): Promise<void> { await this.resetting }
  stopped(sessionId: string): boolean { return this.registrations.get(sessionId)?.stopped ?? false }
  get available(): boolean { return Boolean(this.host?.descriptor() && !this.conflict && !this.resetFailed && this.engine.info) }
  summary() { return { browser: { available: this.available, reason: this.conflict ? 'browser_mcp_name_conflict' : this.resetFailed ? 'browser_disconnected' : !this.host ? 'host_unavailable' : !this.engine.info ? 'engine_not_started' : undefined } } }
  decorate(config: EngineResourceConfig, preferences: ResourcePreferences): EngineResourceConfig {
    const descriptor = this.host?.descriptor()
    this.conflict = config.mcp_config.servers.some(server => server.name === BROWSER_MCP_NAME)
    if (!descriptor || !this.available) return config
    const tools = BROWSER_TOOL_NAMES.filter(tool => preferences.tool_states[BROWSER_MCP_NAME]?.[tool] !== false)
    // Connecting the extension hands the browser over, so a conversation has it
    // unless the user explicitly switched this one off.
    const enabled = preferences.enabled['mcp/' + BROWSER_MCP_NAME] ?? true
    return { ...config, mcp_config: { servers: [...config.mcp_config.servers, { name: BROWSER_MCP_NAME, transport: 'streamable-http', url: descriptor.endpoint, headers: { Authorization: 'Bearer ' + descriptor.bearer }, enabled, tool_filter: { whitelist: tools }, tool_states: { ...preferences.tool_states[BROWSER_MCP_NAME] } }] } }
  }
  preloadTools(config: EngineResourceConfig): string[] {
    const descriptor = this.host?.descriptor()
    const server = config.mcp_config.servers.find(item => item.name === BROWSER_MCP_NAME)
    return this.available && descriptor && server?.enabled && server.url === descriptor.endpoint
      ? ['mcp__' + BROWSER_MCP_NAME + '__browser_tabs'] : []
  }
  private desired(s: LiveSession, config: EngineResourceConfig, supportsImages: boolean): BrowserSessionRegistration {
    const server = config.mcp_config.servers.find(server => server.name === BROWSER_MCP_NAME)
    const tools = BROWSER_TOOL_NAMES.filter(tool => server?.tool_states?.[tool] !== false && (!server?.tool_filter?.whitelist?.length || server.tool_filter.whitelist.includes(tool)) && !server?.tool_filter?.blacklist?.includes(tool))
    return { sessionId: s.stored.id, mode: s.stored.mode as PermissionMode, enabled: Boolean(server?.enabled && this.available && server.url === this.host?.descriptor()?.endpoint), tools, supportsImages: s.browserSupportsImages ?? this.registrations.get(s.stored.id)?.supportsImages ?? supportsImages, stopped: this.registrations.get(s.stored.id)?.stopped ?? false }
  }
  async prepare(s: LiveSession, config: EngineResourceConfig, supportsImages: boolean): Promise<void> {
    if (!this.host || s.stored.parent) return
    await this.resetting
    const next = this.desired(s, config, supportsImages), old = this.registrations.get(s.stored.id)
    await this.send({ ...next, enabled: Boolean(old?.enabled && next.enabled), tools: next.tools.filter(tool => old?.tools.includes(tool)) })
  }
  async commit(s: LiveSession, config: EngineResourceConfig, supportsImages: boolean): Promise<void> {
    if (!this.host || s.stored.parent) return
    await this.resetting
    await this.send(this.desired(s, config, supportsImages))
  }
  private async send(registration: BrowserSessionRegistration): Promise<void> {
    if (!this.host) return
    if (JSON.stringify(this.registrations.get(registration.sessionId)) === JSON.stringify(registration)) return
    if (registration.enabled) this.uncertain.add(registration.sessionId)
    try { await this.host.request({ action: 'register', registration }) }
    catch (error) {
      // A host that never acknowledged access for this conversation cannot own
      // any of its tabs. Optional browser failure must not block ordinary chat.
      // Once an enable request may have reached main, revocation needs an ACK.
      if (!registration.enabled && !this.registrations.get(registration.sessionId)?.enabled && !this.uncertain.has(registration.sessionId)) {
        this.log('browser registration unavailable for inactive session: ' + String(error))
        return
      }
      throw error
    }
    this.uncertain.delete(registration.sessionId)
    this.registrations.set(registration.sessionId, registration)
  }
  async stop(sessionId: string): Promise<void> {
    const old = this.registrations.get(sessionId)
    if (old) await this.send({ ...old, stopped: true })
  }
  async resume(sessionId: string): Promise<void> {
    const old = this.registrations.get(sessionId)
    if (old) await this.send({ ...old, stopped: false })
  }
  async mode(sessionId: string, mode: PermissionMode): Promise<void> {
    const old = this.registrations.get(sessionId)
    if (old) await this.send({ ...old, mode })
  }
  async model(sessionId: string, supportsImages: boolean): Promise<void> {
    const old = this.registrations.get(sessionId)
    if (old) await this.send({ ...old, supportsImages })
  }
  async revoke(sessionId: string, remove = false): Promise<void> {
    if (this.host) await this.host.request({ action: 'revoke', sessionId, remove })
    this.registrations.delete(sessionId)
    this.uncertain.delete(sessionId)
  }
  reset(): void {
    this.registrations.clear()
    if (!this.host || this.resetting) return
    this.resetting = this.host.request({ action: 'reset' }).then(() => { this.resetFailed = false; this.uncertain.clear() }, error => { this.resetFailed = true; this.log('browser reset failed: ' + String(error)) }).finally(() => { this.resetting = null })
  }
}
