import { createHash, randomUUID } from 'node:crypto'
import { RequestError } from '@agentclientprotocol/sdk'
import { resourcePresentation } from '@monkeyai/protocol/resource-ownership'
import type { ModelThinking, ResourceIssue, ResourcePreferences, ResourceSnapshot, SessionResourceState } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { Engine, EngineModelConfig, EngineResourceConfig, EngineSession, PermissionMode } from '../engines/types.ts'
import { selectedPreloadTools } from '../engines/ohmyagent/preload.ts'
import type { ConfigSync } from '../sync/config-sync.ts'
import type { ResourceSync } from '../sync/resources.ts'
import type { ResourceLibrary, CompiledExpert } from '../sync/resource-library.ts'
import type { ModelRegistry } from '../models.ts'
import { changeResourcePreferences, type LocalConfig } from '../store/local-config.ts'
import type { StoredSession } from '../store/sessions.ts'
import { writeResourceCatalog } from '../store/resource-catalog.ts'
import { localMcpFile } from '../store/resource-paths.ts'
import { ruleFilePath } from '../store/rule-files.ts'
import { isActive, setPhase, type LiveSession } from './live-session.ts'
import { ApiError } from './api.ts'
import type { HostResources } from './host-resources.ts'

// 会话资源协调：把账号资源目录、会话的资源选择和连接器解析组合成引擎的 resource_config，
// 负责激活时下发、变化时热更新、状态快照合并，以及把实际生效状态广播给客户端。
// LiveSession 上 resource* / connector* 字段只由这里读写。

type Resolved = Awaited<ReturnType<ResourceLibrary['resolveConnectors']>>
type Configuration = { model: string; modelConfig: EngineModelConfig & { thinking: ModelThinking } }
type Prepared = { expert: CompiledExpert | undefined; preferences: ResourcePreferences; preparationId: string }
type PreparedSession = Prepared & { resolved: Resolved; config: EngineResourceConfig }
/** 服务端对解析请求回 404：本地目录里某个 id 已在服务端删除或重建。目录只在启动时和每 5 分钟刷新，这期间就是过期的 */
const staleCatalog = (error: unknown): error is ApiError => error instanceof ApiError && error.status === 404

export interface SessionResourcesDeps {
  hostResources?: HostResources
  engine: Engine
  library: ResourceLibrary
  local: LocalConfig
  models: ModelRegistry
  resources: ResourceSync | null
  configSync: ConfigSync | null
  profileDir: string
  closing(): boolean
  /** 会话仍是内存中的当前实例 */
  current(s: LiveSession): boolean
  find(sessionId: string): LiveSession | undefined
  activeSessions(): LiveSession[]
  writeState(s: LiveSession, state: Partial<StoredSession>): void
  broadcast(method: string, params: unknown): void
}

export class SessionResources {
  private readonly deps: SessionResourcesDeps
  private instanceSeq = 0

  constructor(deps: SessionResourcesDeps) {
    this.deps = deps
    deps.engine.on('resourcesChanged', (id, snapshot) => {
      const session = deps.find(id)
      if (session && isActive(session)) this.accept(session, snapshot)
    })
  }

  private get library(): ResourceLibrary {
    return this.deps.library
  }

  preloadTools(config: EngineResourceConfig): string[] {
    return selectedPreloadTools(config, this.deps.hostResources?.preloadTools(config))
  }

  /** 解析被 404 拒绝后立即同步一次服务端目录（正常只有启动时和每 5 分钟一次），再把内存视图和账号目录刷到最新 */
  private async syncCatalogs(): Promise<void> {
    await this.deps.configSync?.refresh()
    this.refreshCatalogs()
  }

  /** 让账号目录里的资源清单与内存视图一致 */
  refreshCatalogs(): void {
    const { profileDir, configSync, resources, local, models } = this.deps
    this.library.refresh()
    const owner = configSync?.userId
    writeResourceCatalog(profileDir, 'models', models.list().map(model => ({ ...model, name: model.display_name, ...resourcePresentation(model, owner) })), Boolean(configSync && configSync.status().version !== null))
    writeResourceCatalog(profileDir, 'skills', this.library.skills.map(skill => ({ ...skill, scope: skill.scope!, origin: skill.origin!, available: !skill.error })), !resources || resources.ready('skills'))
    writeResourceCatalog(profileDir, 'experts', this.library.experts.map(expert => ({ ...expert, name: expert.definition.name, description: expert.definition.description, scope: expert.scope!, origin: expert.origin!, available: !expert.error })), !resources || resources.ready('experts'))
    writeResourceCatalog(profileDir, 'rules', this.library.rules.map(rule => ({ ...rule, scope: rule.scope!, origin: rule.origin!, path: ruleFilePath(profileDir, rule) })), !resources || resources.rulesReady())
    writeResourceCatalog(profileDir, 'connectors', [
      ...(resources?.connectors() ?? []).map(connector => ({ ...connector, ...resourcePresentation(connector, owner) })),
      ...local.mcpConfig().map(server => ({ id: 'mcp/' + server.name, name: server.name, scope: 'mine' as const, origin: 'local' as const, path: localMcpFile(profileDir) })),
    ], !resources || resources.ready('connectors'))
  }

  /** 资源目录变化后：刷新清单、通知设置页，并给所有活动会话热更新 */
  async apply(): Promise<void> {
    if (this.deps.closing()) return
    this.refreshCatalogs()
    this.deps.broadcast(M.configChanged.name, {})
    await Promise.all(this.deps.activeSessions().map(s => this.queue(s)))
  }

  preferences(s: LiveSession): ResourcePreferences {
    if (!s.stored.resourcePreferences) this.deps.writeState(s, { resourcePreferences: this.library.capturePreferences(), resourcePreferencesRevision: 1 })
    return s.stored.resourcePreferences!
  }

  state(s: LiveSession): SessionResourceState {
    const preferences = this.preferences(s)
    const expert = s.resourceExpert
    // 本机 MCP 读不出来不阻止会话，但要让界面知道这些服务没有生效
    const localIssues: ResourceIssue[] = this.deps.local.mcpError() ? [{ code: 'local_mcp_unreadable', blocking: false }] : []
    return { sessionId: s.stored.id, instance: s.resourceInstance ?? 0, snapshot: s.resourceSnapshot ?? null, updating: Boolean(s.resourceTask), error: s.resourceError ?? s.connectorError ?? (s.resourceTask ? undefined : this.ruleProblem(s)) ?? null, connectors: s.connectors, connectorIssues: localIssues.length ? [...(s.connectorIssues ?? []), ...localIssues] : s.connectorIssues,
      ...(expert ? { expert: { id: expert.id, name: expert.definition.name, description: expert.definition.description, skills: expert.skills, ruleIds: expert.definition.rule_ids, connectors: expert.definition.connectors, scope: expert.scope, origin: expert.origin, user: expert.user, ownership_type: expert.ownership_type } } : {}),
      preferences, preferencesRevision: s.stored.resourcePreferencesRevision ?? 1 }
  }

  notify(s: LiveSession): void {
    if (!this.deps.closing() && this.deps.current(s)) this.deps.broadcast(M.sessionResourcesChanged.name, this.state(s))
  }

  accept(s: LiveSession, snapshot: ResourceSnapshot): void {
    if (s.resourceSnapshot && s.resourceSnapshot.state_version >= snapshot.state_version) return
    s.resourceSnapshot = snapshot
    this.library.settled(s.stored.id, snapshot)
    this.notify(s)
  }

  /** 引擎里的会话实例已确认存在时补查一次实际状态 */
  async refreshState(s: LiveSession): Promise<SessionResourceState> {
    if (isActive(s)) this.accept(s, await this.deps.engine.listResources(s.stored.id))
    return this.state(s)
  }

  ruleProblem(s: LiveSession): string | undefined {
    if (!isActive(s)) return
    const preferences = this.preferences(s)
    const failed = s.resourceSnapshot ? this.library.unavailableRules(s.resourceSnapshot, preferences, s.resourceExpert) : this.library.selectedRules(preferences, s.resourceExpert)
    if (failed.length) return '规则尚未生效：' + failed.map(rule => rule.name).join('、') + '。请刷新配置后重试'
  }

  connectorProblem(issues: ResourceIssue[]): string | undefined {
    const issue = issues.find(item => item.blocking)
    if (!issue) return
    const name = this.deps.resources?.connectors().find(c => c.id === issue.connector_id)?.name ?? ''
    const messages: Record<string, string> = { credential_selection_required: '请选择本会话使用的凭证', authorization_required: '需要配置或重新授权凭证', missing_connector: '所需工具已不可用', tools_unavailable: '没有可用操作，请在设置中测试此凭证', expert_unavailable: '专家依赖暂不可用' }
    return (name ? name + '：' : '') + (messages[issue.code] ?? '所选资源暂不可用')
  }

  /** 会话内改资源选择：保存选择，热更新，返回最新状态 */
  async change(s: LiveSession, change: Parameters<typeof changeResourcePreferences>[1]): Promise<SessionResourceState> {
    const preferences = changeResourcePreferences(this.preferences(s), change)
    this.library.validateChange(change, s.resourceExpert)
    this.deps.writeState(s, { resourcePreferences: preferences, resourcePreferencesRevision: (s.stored.resourcePreferencesRevision ?? 1) + 1 })
    s.connectorError = undefined
    const updating = this.queue(s)
    this.notify(s)
    await updating
    return this.state(s)
  }

  // ---------- 新建会话的资源准备 ----------

  /** 新建会话前：确定专家、初始选择并解析连接，登记一份准备期引用（成功后由调用方释放）。
   * 解析被服务端 404 拒绝说明目录过期：立即同步一次、按新目录重新准备再试一次；仍失败给可读提示。失败时这里自己释放引用 */
  async prepareNew(expertId: string | undefined, changes: unknown): Promise<PreparedSession> {
    let prepared = this.prepare(expertId, changes)
    try {
      return await this.resolvePrepared(prepared)
    } catch (error) {
      this.library.release(prepared.preparationId)
      if (!staleCatalog(error)) throw error
      await this.syncCatalogs()
      prepared = this.prepare(expertId, changes)
      try {
        return await this.resolvePrepared(prepared)
      } catch (retryError) {
        this.library.release(prepared.preparationId)
        if (!staleCatalog(retryError)) throw retryError
        throw new Error(`所选资源已在服务端删除或变更（HTTP ${retryError.status}），请重新选择专家、技能、规则或工具凭证后再试`)
      }
    }
  }

  private prepare(expertId: string | undefined, changes: unknown): Prepared {
    this.refreshCatalogs()
    const expert = this.library.expert(expertId)
    let preferences = this.library.capturePreferences(expert)
    if (changes !== undefined) {
      if (!Array.isArray(changes) || changes.length > 1000) throw RequestError.invalidParams({ reason: 'invalid_resource_choices' })
      for (const change of changes) {
        preferences = changeResourcePreferences(preferences, change)
        this.library.validateChange(change, expert)
      }
    }
    const preparationId = 'create-' + randomUUID()
    this.library.retain(preparationId, this.library.configuration(1, this.apiKey(), expert, preferences), expert)
    return { expert, preferences, preparationId }
  }

  /** 解析连接器并生成首个 resource_config；阻塞性问题直接抛错 */
  private async resolvePrepared(prepared: Prepared): Promise<PreparedSession> {
    const { preparationId, expert, preferences } = prepared
    const resolved = await this.library.resolveConnectors(preferences, expert)
    const connectionError = this.connectorProblem(resolved.issues)
    if (connectionError) throw new Error(connectionError)
    const bound = { ...preferences, connector_bindings: resolved.bindings }
    await this.deps.hostResources?.ready()
    const base = this.library.configuration(1, this.apiKey(), expert, bound, resolved.connectors)
    const config = this.deps.hostResources?.decorate(base, bound) ?? base
    this.library.retain(preparationId, config, expert)
    return { ...prepared, preferences: bound, resolved, config }
  }

  /** 新建成功：登记会话的资源字段并接收引擎返回的首个快照 */
  adopt(s: LiveSession, expert: CompiledExpert | undefined, resolved: Resolved, config: EngineResourceConfig, snapshot: ResourceSnapshot | undefined): void {
    s.resourceExpert = expert
    s.connectors = resolved.connectors
    s.connectorIssues = resolved.issues
    s.resourceSignature = this.fingerprint(config)
    s.resourceInstance = ++this.instanceSeq
    this.library.retain(s.stored.id, config, expert)
    if (snapshot) this.accept(s, snapshot)
  }

  release(id: string): void {
    this.library.release(id)
  }

  ids(config: EngineResourceConfig): string[] {
    return [...config.rules, ...config.skills, ...config.experts].filter(r => r.enabled).map(r => r.id)
  }

  // ---------- 激活 ----------

  /** 在引擎里恢复会话实例；并发调用共享同一次激活 */
  activate(s: LiveSession, configuration: Configuration): Promise<EngineSession> {
    if (s.activating) return s.activating
    const task = this.activateSession(s, configuration).finally(() => { if (s.activating === task) s.activating = undefined })
    s.activating = task
    return task
  }

  private async activateSession(s: LiveSession, configuration: Configuration): Promise<EngineSession> {
    if (this.deps.closing()) throw new Error('Runtime is shutting down')
    setPhase(s, 'activating')
    try {
      return await this.activateInEngine(s, configuration)
    } finally {
      if (s.phase === 'activating') setPhase(s, 'created')
    }
  }

  private async activateInEngine(s: LiveSession, configuration: Configuration): Promise<EngineSession> {
    const { engine } = this.deps
    this.refreshCatalogs()
    let preferences = this.preferences(s)
    let expert = this.library.expert(s.stored.expertId)
    s.resourceExpert = expert
    this.library.retain(s.stored.id, this.library.configuration((s.stored.resourceRevision ?? 0) + 1, this.apiKey(), expert, preferences), expert)
    let resolved: Resolved
    try {
      try { resolved = await this.library.resolveConnectors(preferences, expert) }
      catch (error) {
        if (!staleCatalog(error)) throw error
        // 目录过期：同步后按新目录再试一次，别急着把会话标成连接不可用
        await this.syncCatalogs()
        preferences = this.preferences(s)
        expert = this.library.expert(s.stored.expertId)
        s.resourceExpert = expert
        this.library.retain(s.stored.id, this.library.configuration((s.stored.resourceRevision ?? 0) + 1, this.apiKey(), expert, preferences), expert)
        resolved = await this.library.resolveConnectors(preferences, expert)
      }
    } catch {
      this.library.release(s.stored.id)
      s.connectorError = '连接或所选凭证已不可用，请在工具菜单中重新选择或刷新配置'
      s.connectorIssues = [{ code: 'resolution_failed', blocking: true }]
      this.notify(s)
      throw new Error(s.connectorError)
    }
    if (this.deps.closing() || !this.deps.current(s)) { this.library.release(s.stored.id); throw new Error('Session closed during activation') }
    this.rememberConnections(s, resolved)
    if (s.connectorError) { this.library.release(s.stored.id); throw new Error(s.connectorError) }
    await this.deps.hostResources?.ready()
    const baseConfig = this.library.configuration((s.stored.resourceRevision ?? 0) + 1, this.apiKey(), expert, preferences, resolved.connectors)
    const resourceConfig = this.deps.hostResources?.decorate(baseConfig, preferences) ?? baseConfig
    const instance = s.resourceInstance = ++this.instanceSeq
    s.resourceSnapshot = undefined
    // 激活按 meta 里已生效的 revision 起算，之前那个引擎实例上发过的尝试不再计入
    s.resourceAttempt = undefined
    this.clearPending(s)
    this.library.retain(s.stored.id, resourceConfig, expert)
    try {
      await this.deps.hostResources?.prepare(s, resourceConfig, Boolean(configuration.modelConfig.supports_images))
      const r = await engine.createSession({ cwd: s.stored.cwd, resume: s.stored.id, permissionMode: s.stored.mode as PermissionMode, ...configuration, expertId: s.stored.expertId, resourceConfig, preloadTools: this.preloadTools(resourceConfig) })
      if (this.deps.closing() || !this.deps.current(s) || s.resourceInstance !== instance) {
        await engine.destroySession(r.sessionId).catch(() => {})
        throw new Error('Session closed during activation')
      }
      setPhase(s, 'ready')
      s.browserSupportsImages = Boolean(configuration.modelConfig.supports_images)
      s.resourceExpert = expert
      s.resourceError = undefined
      s.resourceSignature = this.fingerprint(resourceConfig)
      this.deps.writeState(s, { expertId: r.expertId, resourceRevision: resourceConfig.revision, resourceIds: this.ids(resourceConfig) })
      if (r.resources) this.accept(s, r.resources)
      await this.deps.hostResources?.commit(s, resourceConfig, Boolean(configuration.modelConfig.supports_images))
      await this.queue(s)
      if (this.deps.closing() || !this.deps.current(s) || s.resourceInstance !== instance) throw new Error('Session closed during activation')
      return r
    } catch (error) {
      this.library.release(s.stored.id)
      throw error
    }
  }

  // ---------- 热更新 ----------

  /** 把当前选择同步给引擎；同一会话串行，请求期间的改动会再跑一轮 */
  queue(s: LiveSession): Promise<void> {
    if (!isActive(s) || this.deps.closing()) return Promise.resolve()
    s.resourceWanted = true
    if (s.resourceTask) return s.resourceTask
    const { engine } = this.deps
    const instance = s.resourceInstance
    const current = () => !this.deps.closing() && isActive(s) && s.resourceInstance === instance && this.deps.current(s)
    let retryRules = Boolean(this.ruleProblem(s))
    const task = Promise.resolve().then(async () => {
      while (s.resourceWanted && current()) {
        s.resourceWanted = false
        try {
          await this.deps.hostResources?.ready()
          if (!current()) return
          // 失败后保留的请求只在选择与目录都没动过时原样重试。用户改了开关就必须作废：
          // 否则重试会一直发那份出错的配置，而"关掉出错的资源"这个自救操作永远发不出去。
          const stamp = this.pendingStamp(s)
          const previous = s.resourcePendingStamp
          if (s.resourcePending && (previous?.preferences !== stamp.preferences || previous?.catalog !== stamp.catalog || previous?.host !== stamp.host)) this.clearPending(s, true)
          let config = s.resourcePending
          if (!config) {
            const preferences = structuredClone(this.preferences(s)), version = s.stored.resourcePreferencesRevision, catalogVersion = this.library.revision
            let resolved: Resolved
            try { resolved = await this.library.resolveConnectors(preferences, s.resourceExpert) }
            catch {
              resolved = { connectors: [], issues: [{ code: 'resolution_failed', blocking: true }], bindings: preferences.connector_bindings }
            }
            if (!current()) return
            if (version !== s.stored.resourcePreferencesRevision || catalogVersion !== this.library.revision) { s.resourceWanted = true; continue }
            this.rememberConnections(s, resolved)
            const base = this.library.configuration(this.nextRevision(s), this.apiKey(), s.resourceExpert, this.preferences(s), resolved.connectors)
            config = this.deps.hostResources?.decorate(base, this.preferences(s)) ?? base
          }
          const signature = this.fingerprint(config)
          if (signature === s.resourceSignature && !s.resourceError && !retryRules) {
            await this.deps.hostResources?.commit(s, config, Boolean(s.stored.model && this.deps.models.runtimeConfig(s.stored.model, s.stored.thinking ?? null)?.supports_images))
            continue
          }
          retryRules = false
          s.resourcePending = config
          s.resourcePendingStamp = this.pendingStamp(s)
          s.resourceAttempt = Math.max(s.resourceAttempt ?? 0, config.revision)
          this.library.retain(s.stored.id, config, s.resourceExpert)
          const supportsImages = Boolean(s.stored.model && this.deps.models.runtimeConfig(s.stored.model, s.stored.thinking ?? null)?.supports_images)
          await this.deps.hostResources?.prepare(s, config, supportsImages)
          await engine.updateResources(s.stored.id, config)
          if (!current()) return
          await this.deps.hostResources?.commit(s, config, supportsImages)
          this.accepted(s, config)
          s.resourceWanted = true // Recheck edits made while this request was in flight.
          this.accept(s, await engine.listResources(s.stored.id))
        } catch (error) {
          if (!current()) return
          s.resourceError = (error as Error).message
          const pending = s.resourcePending
          if (pending) {
            try {
              const snapshot = await engine.listResources(s.stored.id)
              if (!current()) return
              if (snapshot.revision === pending.revision) {
                await this.deps.hostResources?.commit(s, pending, Boolean(s.stored.model && this.deps.models.runtimeConfig(s.stored.model, s.stored.thinking ?? null)?.supports_images))
                this.accepted(s, pending)
                s.resourceWanted = true
              } else if ((error as { code?: number }).code === -32602) {
                this.clearPending(s, true)
              }
              this.accept(s, snapshot)
            } catch { /* Keep the exact request for an idempotent retry. */ }
          }
        }
      }
    }).finally(() => {
      if (s.resourceTask === task) s.resourceTask = undefined
      this.notify(s)
    })
    s.resourceTask = task
    this.notify(s)
    return task
  }

  // ---------- 生命周期钩子 ----------

  /** 引擎退出：实例作废，引用释放，等重新激活 */
  onEngineExit(s: LiveSession): void {
    s.resourceInstance = ++this.instanceSeq
    s.resourceSnapshot = undefined
    s.resourceSignature = undefined
    s.resourceAttempt = undefined
    this.clearPending(s)
    this.library.release(s.stored.id)
    this.notify(s)
  }

  /** 会话开始关闭：让在途的激活与热更新作废 */
  onClosing(s: LiveSession): void {
    s.resourceInstance = ++this.instanceSeq
  }

  /** 会话已在引擎里销毁 */
  onClosed(s: LiveSession): void {
    s.resourceSnapshot = undefined
    s.resourceError = undefined
    this.notify(s)
    if (!s.activating) this.library.release(s.stored.id)
  }

  // ---------- 内部 ----------

  private apiKey(): string | undefined {
    return this.deps.configSync?.key()?.api_key
  }

  private fingerprint(config: EngineResourceConfig): string {
    return createHash('sha256').update(JSON.stringify({ ...config, revision: 0 })).digest('hex')
  }

  /** 保留的请求是按哪一版选择与目录算出来的 */
  private pendingStamp(s: LiveSession): { preferences: number; catalog: number; host?: number } {
    return { preferences: s.stored.resourcePreferencesRevision ?? 1, catalog: this.library.revision, ...(this.deps.hostResources ? { host: this.deps.hostResources.revision } : {}) }
  }

  /**
   * 下一次热更新用的 revision。已生效的和已发出过的都要越过：
   * 一次失败之后重算出的配置内容不同，若沿用同一个 revision，引擎回的快照就分不清生效的是哪一份。
   */
  private nextRevision(s: LiveSession): number {
    return Math.max(s.stored.resourceRevision ?? 0, s.resourceAttempt ?? 0) + 1
  }

  /** 清掉保留的请求；discard 为真时连同它占用的资源包租约一起放掉 */
  private clearPending(s: LiveSession, discard = false): void {
    if (discard && s.resourcePending) this.library.discard(s.stored.id, s.resourcePending.revision)
    s.resourcePending = undefined
    s.resourcePendingStamp = undefined
  }

  private accepted(s: LiveSession, config: EngineResourceConfig): void {
    s.resourceSignature = this.fingerprint(config)
    this.clearPending(s)
    s.resourceError = undefined
    this.deps.writeState(s, { resourceRevision: config.revision, resourceIds: this.ids(config) })
  }

  private rememberConnections(s: LiveSession, result: Resolved): void {
    s.connectors = result.connectors
    s.connectorIssues = result.issues
    s.connectorError = this.connectorProblem(result.issues)
    const previous = this.preferences(s)
    if (JSON.stringify(previous.connector_bindings) !== JSON.stringify(result.bindings)) this.deps.writeState(s, {
      resourcePreferences: { ...previous, connector_bindings: result.bindings }, resourcePreferencesRevision: (s.stored.resourcePreferencesRevision ?? 1) + 1,
    })
  }
}
