import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { RequestError } from '@agentclientprotocol/sdk'
import { CAPABILITY_SESSION_HEADER, type CapabilityAvailability, type CapabilityCreateResponse, type CapabilityManifest, type CapabilityMcpServer, type CapabilityPhase, type CapabilityProfile, type CapabilityServerAccess, type CapabilitySessionRequest, type ResourcePreferences } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { Engine, EngineMcpServer, EngineResourceConfig, EngineResourceRef } from '../engines/types.ts'
import type { LiveSession } from '../server/live-session.ts'
import type { CapabilityRegistry, RegisteredCapability } from './registry.ts'

// 按清单把能力装进会话（docs/RUNTIME-ARCHITECTURE.md 4.3、4.4）：给引擎配置添服务、规则与内置工具限制，
// 并在会话状态变化时请求声明了 lifecycle 的能力。能力的凭据只进本次下发给引擎的配置，不进公开状态与会话记录。
//
// 访问的收放与引擎同步：preparing 在引擎采用新配置之前，只收窄不放宽；active 在采用之后给出实际访问。
// 能力没应答时：从未启用过它的会话记日志放过，不挡普通对话；启用过的会话必须得到应答，否则失败关闭。

/** 会话在装配时可见的身份；新建会话在拿到 ID 之前没有 id */
export interface CapabilityScope {
  id?: string
  cwd: string
  capabilities?: Record<string, Record<string, unknown>>
  /** 一次性会话只装点名的能力，不装 auto 的 */
  namedOnly?: boolean
}

interface Registration {
  servers: Record<string, CapabilityServerAccess>
  mode: string
  supportsImages: boolean
  stopped: boolean
}

interface Applied {
  capability: RegisteredCapability
  profile: CapabilityProfile
  /** 会话负载点名了这项能力（不只是 auto） */
  named: boolean
  payload?: Record<string, unknown>
}

export interface CapabilitySessionsDeps {
  registry: CapabilityRegistry
  engine: Engine
  /** 注册能力的连接是否还在 */
  alive(owner: RegisteredCapability['owner']): boolean
  log(line: string): void
  timeoutMs?: number
  createTimeoutMs?: number
}

const anyEnabled = (registration?: Registration): boolean => Object.values(registration?.servers ?? {}).some(server => server.enabled)
/** creating 可能要下载模板等大文件，比别的生命周期请求等得久 */
const CREATE_TIMEOUT_MS = 120_000
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** 能力随清单带来的专家包：runtime 从 dir 读，按 id 装进专家目录 */
export interface CapabilityExpert {
  id: string
  dir: string
  capability: string
  /** 这项能力给引擎的全部工具，校验专家包声明的依赖 */
  tools: string[]
  servers: string[]
}

export function scopeOf(s: LiveSession): CapabilityScope {
  return { id: s.stored.id, cwd: s.stored.cwd, ...(s.stored.capabilities ? { capabilities: s.stored.capabilities } : {}) }
}

export class CapabilitySessions {
  private readonly deps: CapabilitySessionsDeps
  private readonly registrations = new Map<string, Registration>()
  private readonly contexts = new Map<string, { cwd: string; payload?: Record<string, unknown> }>()
  private readonly uncertain = new Set<string>()
  private readonly conflicts = new Set<string>()
  private readonly resetFailed = new Set<string>()
  private resetting: Promise<void> | null = null
  /** 各能力当前由哪个连接注册 */
  private owners = new Map<string, unknown>()
  /** 各能力最近一次在线时带来的专家包：能力下线（崩溃、重启中）期间仍发布，用它的会话还能对话，只是少了工具 */
  private readonly rememberedExperts = new Map<string, CapabilityExpert[]>()
  /** 已记过日志的"点名了不存在的 profile" */
  private readonly unknownProfiles = new Set<string>()

  constructor(deps: CapabilitySessionsDeps) {
    this.deps = deps
    this.owners = new Map(deps.registry.list().map(capability => [capability.manifest.id, capability.ownerKey]))
    deps.registry.onChanged(() => this.ownersChanged())
  }

  /** 能力换了进程（或下线）：新进程不知道旧进程收到过哪些会话，下次装配要把生命周期从头发给它 */
  private ownersChanged(): void {
    const current = new Map(this.deps.registry.list().map(capability => [capability.manifest.id, capability.ownerKey]))
    for (const [id, owner] of this.owners) {
      if (current.get(id) === owner) continue
      for (const map of [this.registrations, this.contexts]) for (const key of [...map.keys()]) if (key.startsWith(id + '\0')) map.delete(key)
      for (const key of [...this.uncertain]) if (key.startsWith(id + '\0')) this.uncertain.delete(key)
    }
    this.owners = current
  }

  get revision(): number {
    return this.deps.registry.revision
  }

  async ready(): Promise<void> {
    await this.resetting
  }

  /** 能力重新注册：之前的重置失败作废 */
  registered(id: string): void {
    this.resetFailed.delete(id)
  }

  /** 引擎可见的服务名属于哪项能力 */
  capabilityOf(server: string): string | undefined {
    const found = this.deps.registry.server(server)
    return found?.server.agent ? found.capability.manifest.id : undefined
  }

  available(id: string): boolean {
    return !this.reason(id)
  }

  private reason(id: string): string | undefined {
    const entry = this.deps.registry.get(id)
    if (!entry || !this.deps.alive(entry.owner)) return 'capability_unavailable'
    if (this.conflicts.has(id)) return 'mcp_name_conflict'
    if (this.resetFailed.has(id)) return 'capability_unresponsive'
    if (!this.deps.engine.info) return 'engine_not_started'
  }

  /** 设置页与会话资源快照用：只说是否生效与原因，不含地址与凭据 */
  summary(): Record<string, CapabilityAvailability> {
    return Object.fromEntries(this.deps.registry.list().map(({ manifest }) => {
      const reason = this.reason(manifest.id)
      return [manifest.id, { available: !reason, ...(reason ? { reason } : {}), servers: (manifest.provides.mcp ?? []).filter(server => server.agent).map(server => server.name), auto: Boolean(manifest.session?.auto) }]
    }))
  }

  private applicable(scope: CapabilityScope): Applied[] {
    return this.deps.registry.list().flatMap(capability => {
      const { manifest } = capability
      const payload = scope.capabilities?.[manifest.id]
      const named = Boolean(payload)
      if (!named && (!manifest.session?.auto || scope.namedOnly)) return []
      const profileName = typeof payload?.profile === 'string' ? payload.profile : 'default'
      const profile = manifest.session?.profiles?.[profileName] ?? (profileName === 'default' ? {} : undefined)
      // 点名了清单里没有的 profile：什么都不装，不能当成"没写 profile"装上全部服务
      if (!profile) {
        if (!this.unknownProfiles.has(manifest.id + '\0' + profileName)) {
          this.unknownProfiles.add(manifest.id + '\0' + profileName)
          this.deps.log(`capability ${manifest.id}: profile ${profileName} is not in its manifest; nothing installed for sessions naming it`)
        }
        return []
      }
      return [{ capability, profile, named, ...(payload ? { payload } : {}) }]
    })
  }

  /** 会话负载点名了清单里没有的 profile；新建会话时据此拒绝 */
  unknownProfile(scope: CapabilityScope): { capability: string; profile: string } | undefined {
    for (const [id, payload] of Object.entries(scope.capabilities ?? {})) {
      const manifest = this.deps.registry.get(id)?.manifest
      const profile = typeof payload.profile === 'string' ? payload.profile : 'default'
      if (manifest && profile !== 'default' && !manifest.session?.profiles?.[profile]) return { capability: id, profile }
    }
  }

  private installed(manifest: CapabilityManifest, profile: CapabilityProfile): CapabilityMcpServer[] {
    const agent = (manifest.provides.mcp ?? []).filter(server => server.agent)
    return profile.mcp ? agent.filter(server => Object.hasOwn(profile.mcp!, server.name)) : agent
  }

  /** 点名的能力里第一个指定了专家的；它压过会话自己选的专家（设计会话总是用设计专家） */
  expert(scope: CapabilityScope): string | undefined {
    return this.applicable(scope).find(applied => applied.named && applied.profile.expert)?.profile.expert
  }

  /**
   * 能力带来的专家包。能力下线后沿用它最近一次在线时的清单：用它的会话照常能对话，只是这项能力的工具不在；
   * 能力自己注销（unregistered）才真的撤下。重启 runtime 后要等能力重新注册才有
   */
  experts(): CapabilityExpert[] {
    for (const capability of this.deps.registry.list()) {
      if (!this.deps.alive(capability.owner)) continue
      const { manifest } = capability
      const agent = (manifest.provides.mcp ?? []).filter(server => server.agent)
      const experts = (manifest.provides.experts ?? []).map(expert => ({ id: expert.id, dir: expert.path, capability: manifest.id, tools: agent.flatMap(server => server.tools), servers: agent.map(server => server.name) }))
      if (experts.length) this.rememberedExperts.set(manifest.id, experts)
      else this.rememberedExperts.delete(manifest.id)
    }
    return [...this.rememberedExperts.values()].flat()
  }

  /** 能力自己注销了：它的专家包跟着撤下 */
  unregistered(id: string): void {
    this.rememberedExperts.delete(id)
  }

  /** 点名但不在线的能力；新建会话时据此拒绝，免得建出一个缺了能力的会话 */
  missing(scope: CapabilityScope): string[] {
    return Object.keys(scope.capabilities ?? {}).filter(id => !this.deps.registry.get(id) || !this.available(id))
  }

  /**
   * 新会话在引擎建会话之前：请求点名它的 lifecycle 能力（creating），能力准备自己的文件并可以补充负载。
   * 返回合并后的负载；能力报错时原样带上它给的原因
   */
  async create(scope: CapabilityScope & { id: string }, mode: string, supportsImages: boolean): Promise<Record<string, Record<string, unknown>> | undefined> {
    await this.resetting
    if (!scope.capabilities) return undefined
    const merged = structuredClone(scope.capabilities)
    const targets = this.applicable(scope).filter(applied => applied.named && applied.capability.manifest.lifecycle)
    const results = await Promise.allSettled(targets.map(async applied => {
      const id = applied.capability.manifest.id
      const params: CapabilitySessionRequest = { capability: id, sessionId: scope.id, cwd: scope.cwd, phase: 'creating', mode, model: { supportsImages }, stopped: false, servers: {}, ...(applied.payload ? { payload: applied.payload } : {}) }
      let result: CapabilityCreateResponse | undefined
      try { result = await this.request(applied.capability, M.capabilitySession.name, params, this.deps.createTimeoutMs ?? CREATE_TIMEOUT_MS) as CapabilityCreateResponse | undefined }
      catch (error) {
        const reason = (error as { data?: { reason?: unknown } }).data?.reason
        this.deps.log(`capability ${id} could not prepare session ${scope.id}: ${typeof reason === 'string' ? reason : String(error)}`)
        throw RequestError.invalidParams({ reason: typeof reason === 'string' ? reason : 'capability_unavailable', capability: id })
      }
      if (result?.payload === undefined) return
      if (!isRecord(result.payload) || JSON.stringify(result.payload).length > 16_384) throw RequestError.invalidParams({ reason: 'invalid_capability_payload', capability: id })
      merged[id] = { ...merged[id], ...result.payload }
    }))
    const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (failed) {
      // 别的能力已经为这个会话准备过了：会话建不成，让它们放掉
      await Promise.all(targets.flatMap((applied, index) => results[index]!.status === 'fulfilled'
        ? [this.request(applied.capability, M.capabilitySession.name, { capability: applied.capability.manifest.id, sessionId: scope.id, cwd: scope.cwd, phase: 'released', mode, model: { supportsImages }, stopped: true, servers: {}, ...(applied.payload ? { payload: applied.payload } : {}) } satisfies CapabilitySessionRequest).catch(() => {})]
        : []))
      throw failed.reason
    }
    return merged
  }

  /** 把会话该装的能力添进引擎配置；不改动传入的配置 */
  decorate(config: EngineResourceConfig, preferences: ResourcePreferences, scope: CapabilityScope): EngineResourceConfig {
    const taken = new Set(config.mcp_config.servers.map(server => server.name))
    const servers: EngineMcpServer[] = [...config.mcp_config.servers]
    const rules: EngineResourceRef[] = [...config.rules]
    let builtin = config.builtin_tools
    for (const { capability, profile, named, payload } of this.applicable(scope)) {
      const id = capability.manifest.id
      const installs = this.installed(capability.manifest, profile)
      // 本机工具占了保留的服务名：不能把它当成能力，也不能用能力把它顶掉
      if (installs.some(server => taken.has(server.name))) {
        this.conflicts.add(id)
        continue
      }
      this.conflicts.delete(id)
      if (!this.available(id)) continue
      for (const server of installs) {
        const states = preferences.tool_states[server.name]
        const whitelist = (profile.mcp?.[server.name]?.whitelist ?? server.tools).filter(tool => states?.[tool] !== false)
        servers.push({
          name: server.name,
          transport: 'streamable-http',
          url: server.url,
          headers: { ...server.headers, ...(named && scope.id ? { [CAPABILITY_SESSION_HEADER]: scope.id } : {}) },
          // 能力在线就交给会话，除非用户在这个会话里手动关掉
          enabled: preferences.enabled['mcp/' + server.name] ?? true,
          tool_filter: { whitelist },
          tool_states: { ...states },
        })
      }
      for (const rule of profile.rules ?? []) {
        const path = interpolate(rule.path, scope, payload)
        if (path) rules.push({ id: `capability/${id}/${rule.id}`, path, version: ruleVersion(path), enabled: true })
        else this.deps.log(`capability ${id}: rule ${rule.id} skipped, its path needs a value the session does not have`)
      }
      const allowed = profile.builtin_tools?.whitelist
      if (allowed) builtin = { ...builtin, whitelist: builtin.whitelist?.length ? builtin.whitelist.filter(tool => allowed.includes(tool)) : [...allowed] }
      // 收窄会话里别的服务（不是这项能力自己的）
      for (const rule of profile.restrict_servers ?? []) {
        for (const [index, server] of servers.entries()) {
          if (installs.some(own => own.name === server.name)) continue
          const names = server.tool_filter?.whitelist ?? []
          if (rule.match.every(tool => names.includes(tool))) servers[index] = { ...server, tool_filter: { ...server.tool_filter, whitelist: [...rule.whitelist] } }
        }
      }
    }
    return { ...config, rules, builtin_tools: builtin, mcp_config: { ...config.mcp_config, servers } }
  }

  /** 能力要求预加载的工具；只保留真的装进了这份配置、且启用着的服务上的 */
  preloadTools(config: EngineResourceConfig, scope: CapabilityScope): string[] {
    const wanted: string[] = []
    for (const { capability, profile, payload } of this.applicable(scope)) {
      if (!this.available(capability.manifest.id)) continue
      wanted.push(...profile.preload_tools ?? [])
      for (const variant of profile.variants ?? []) if (Object.entries(variant.when).every(([key, value]) => payload?.[key] === value)) wanted.push(...variant.preload_tools ?? [])
    }
    return [...new Set(wanted)].filter(name => {
      const entry = config.mcp_config.servers.find(server => name.startsWith('mcp__' + server.name + '__'))
      const registered = entry && this.deps.registry.server(entry.name)
      if (!entry?.enabled || !registered || entry.url !== registered.server.url || !this.available(registered.capability.manifest.id)) return false
      // 用户在这个会话里关掉的工具不预加载
      const tool = name.slice(('mcp__' + entry.name + '__').length)
      return entry.tool_states?.[tool] !== false && (!entry.tool_filter?.whitelist?.length || entry.tool_filter.whitelist.includes(tool))
    })
  }

  // ---------- 生命周期 ----------

  private key(capability: string, sessionId: string): string {
    return capability + '\0' + sessionId
  }

  private desired(applied: Applied, s: LiveSession, config: EngineResourceConfig, supportsImages: boolean): Registration {
    const id = applied.capability.manifest.id
    const old = this.registrations.get(this.key(id, s.stored.id))
    const servers: Record<string, CapabilityServerAccess> = {}
    for (const server of this.installed(applied.capability.manifest, applied.profile)) {
      const entry = config.mcp_config.servers.find(item => item.name === server.name)
      const tools = server.tools.filter(tool => entry?.tool_states?.[tool] !== false && (!entry?.tool_filter?.whitelist?.length || entry.tool_filter.whitelist.includes(tool)) && !entry?.tool_filter?.blacklist?.includes(tool))
      servers[server.name] = { enabled: Boolean(entry?.enabled && entry.url === server.url && this.available(id)), tools: entry ? tools : [] }
    }
    return { servers, mode: s.stored.mode, supportsImages: s.capabilitySupportsImages ?? old?.supportsImages ?? supportsImages, stopped: old?.stopped ?? false }
  }

  private lifecycle(s: LiveSession): Applied[] {
    return s.stored.parent ? [] : this.applicable(scopeOf(s)).filter(applied => applied.capability.manifest.lifecycle)
  }

  /** 引擎采用新配置之前：只收窄，新开放的访问等 commit */
  async prepare(s: LiveSession, config: EngineResourceConfig, supportsImages: boolean): Promise<void> {
    await this.resetting
    await Promise.all(this.lifecycle(s).map(applied => {
      const next = this.desired(applied, s, config, supportsImages)
      const old = this.registrations.get(this.key(applied.capability.manifest.id, s.stored.id))
      const servers = Object.fromEntries(Object.entries(next.servers).map(([name, access]) => [name, {
        enabled: Boolean(old?.servers[name]?.enabled && access.enabled),
        tools: access.tools.filter(tool => old?.servers[name]?.tools.includes(tool)),
      }]))
      return this.send(applied.capability, s.stored.id, { cwd: s.stored.cwd, payload: applied.payload }, { ...next, servers }, 'preparing')
    }))
  }

  /** 引擎已采用：给出实际访问 */
  async commit(s: LiveSession, config: EngineResourceConfig, supportsImages: boolean): Promise<void> {
    await this.resetting
    await Promise.all(this.lifecycle(s).map(applied => this.send(applied.capability, s.stored.id, { cwd: s.stored.cwd, payload: applied.payload }, this.desired(applied, s, config, supportsImages), 'active')))
  }

  private async send(capability: RegisteredCapability, sessionId: string, context: { cwd: string; payload?: Record<string, unknown> }, registration: Registration, phase: CapabilityPhase): Promise<void> {
    const key = this.key(capability.manifest.id, sessionId)
    if (JSON.stringify(this.registrations.get(key)) === JSON.stringify(registration)) return
    if (anyEnabled(registration)) this.uncertain.add(key)
    const params: CapabilitySessionRequest = { capability: capability.manifest.id, sessionId, cwd: context.cwd, phase, mode: registration.mode, model: { supportsImages: registration.supportsImages }, stopped: registration.stopped, servers: registration.servers, ...(context.payload ? { payload: context.payload } : {}) }
    try { await this.request(capability, M.capabilitySession.name, params) }
    catch (error) {
      // 能力从没为这个会话打开过访问：可选能力的故障不能挡住普通对话。
      // 打开访问的请求一旦可能到过对方，收回就必须得到应答。
      if (!anyEnabled(registration) && !anyEnabled(this.registrations.get(key)) && !this.uncertain.has(key)) {
        this.deps.log(`capability ${capability.manifest.id} unavailable for inactive session ${sessionId}: ${String(error)}`)
        return
      }
      throw error
    }
    this.uncertain.delete(key)
    this.registrations.set(key, registration)
    this.contexts.set(key, context)
  }

  private async update(sessionId: string, change: (registration: Registration) => Registration, phase: (registration: Registration) => CapabilityPhase): Promise<void> {
    const pending: Promise<void>[] = []
    for (const [key, old] of this.registrations) {
      const [id, session] = key.split('\0')
      const capability = this.deps.registry.get(id)
      if (session !== sessionId || !capability) continue
      const next = change(old)
      pending.push(this.send(capability, sessionId, this.contexts.get(key) ?? { cwd: '' }, next, phase(next)))
    }
    await Promise.all(pending)
  }

  /** 会话里是否有能力处在本轮取消后的停止状态 */
  stopped(sessionId: string): boolean {
    for (const [key, registration] of this.registrations) if (key.endsWith('\0' + sessionId) && registration.stopped) return true
    return false
  }

  stop(sessionId: string): Promise<void> {
    return this.update(sessionId, old => ({ ...old, stopped: true }), () => 'stopped')
  }

  resume(sessionId: string): Promise<void> {
    return this.update(sessionId, old => ({ ...old, stopped: false }), () => 'resumed')
  }

  mode(sessionId: string, mode: string): Promise<void> {
    return this.update(sessionId, old => ({ ...old, mode }), next => next.stopped ? 'stopped' : 'active')
  }

  model(sessionId: string, supportsImages: boolean): Promise<void> {
    return this.update(sessionId, old => ({ ...old, supportsImages }), next => next.stopped ? 'stopped' : 'active')
  }

  /** 会话关闭（remove 为假）或删除：每个可能给它开过访问的能力都要收回 */
  async revoke(sessionId: string, remove = false, scope?: CapabilityScope): Promise<void> {
    const targets = new Map<string, RegisteredCapability>()
    for (const key of this.registrations.keys()) {
      const [id, session] = key.split('\0')
      const capability = this.deps.registry.get(id)
      if (session === sessionId && capability) targets.set(id, capability)
    }
    for (const applied of this.applicable(scope ?? { cwd: '' })) if (applied.capability.manifest.lifecycle) targets.set(applied.capability.manifest.id, applied.capability)
    await Promise.all([...targets.values()].map(async capability => {
      const key = this.key(capability.manifest.id, sessionId)
      const old = this.registrations.get(key)
      const context = this.contexts.get(key) ?? { cwd: scope?.cwd ?? '' }
      const params: CapabilitySessionRequest = { capability: capability.manifest.id, sessionId, cwd: context.cwd, phase: remove ? 'released' : 'closed', mode: old?.mode ?? '', model: { supportsImages: old?.supportsImages ?? false }, stopped: true, servers: {}, ...(context.payload ? { payload: context.payload } : {}) }
      try { await this.request(capability, M.capabilitySession.name, params) }
      catch (error) {
        if (!anyEnabled(old) && !this.uncertain.has(key)) {
          this.deps.log(`capability ${capability.manifest.id} revoke skipped for ${sessionId}: ${String(error)}`)
          this.registrations.delete(key)
          this.contexts.delete(key)
          return
        }
        throw error
      }
      this.registrations.delete(key)
      this.contexts.delete(key)
      this.uncertain.delete(key)
    }))
  }

  /** 引擎重启：旧实例的访问全部作废；能力换新凭据、重新注册后应答，之后的装配用新清单 */
  reset(): void {
    this.registrations.clear()
    this.contexts.clear()
    if (this.resetting) return
    const targets = this.deps.registry.list().filter(capability => capability.manifest.lifecycle && this.deps.alive(capability.owner))
    if (!targets.length) return
    this.resetting = Promise.all(targets.map(capability => this.request(capability, M.capabilityReset.name, { capability: capability.manifest.id }).then(
      () => { this.resetFailed.delete(capability.manifest.id) },
      error => { this.resetFailed.add(capability.manifest.id); this.deps.log(`capability ${capability.manifest.id} reset failed: ${String(error)}`) },
    ))).then(() => { this.uncertain.clear() }).finally(() => { this.resetting = null })
  }

  private request(capability: RegisteredCapability, method: string, params: unknown, timeoutMs = this.deps.timeoutMs ?? 5_000): Promise<unknown> {
    if (!this.deps.alive(capability.owner)) return Promise.reject(new Error('capability_unavailable'))
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('capability_timeout')), timeoutMs) })
    return Promise.race([capability.owner.request(method, params), timeout]).finally(() => clearTimeout(timer))
  }
}

/**
 * 规则文件的版本：内容的摘要。引擎按 path+version 记住规则并核对内容，版本不变而内容变了会被它当作被篡改而丢掉；
 * 能力的任务文件（DESIGN_TASK.md）会在会话进行中改写，所以版本要跟着内容走。读不到时给个固定值，由引擎报 resource_unavailable
 */
function ruleVersion(path: string): string {
  try { return createHash('sha256').update(readFileSync(path)).digest('hex') } catch { return 'missing' }
}

/** ${cwd}、${sessionId}、${capability.<字段>}；缺值返回 undefined */
function interpolate(template: string, scope: CapabilityScope, payload?: Record<string, unknown>): string | undefined {
  let missing = false
  const path = template.replace(/\$\{([a-zA-Z0-9_.]+)\}/g, (_, name: string) => {
    const value = name === 'cwd' ? scope.cwd : name === 'sessionId' ? scope.id : name.startsWith('capability.') ? payload?.[name.slice('capability.'.length)] : undefined
    if (typeof value !== 'string' && typeof value !== 'number' || value === '') { missing = true; return '' }
    return String(value)
  })
  return missing ? undefined : path
}
