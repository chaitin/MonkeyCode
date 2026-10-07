import { createHash, randomUUID } from 'node:crypto'
import { RequestError } from '@agentclientprotocol/sdk'
import { resourcePresentation } from '@monkeyai/protocol/resource-ownership'
import type { ModelThinking, ResourceIssue, ResourcePreferences, ResourceSnapshot, SessionResourceState, SkillPackagesChanged } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { Engine, EngineModelConfig, EngineResourceConfig, EngineSession, PermissionMode } from '../engines/types.ts'
import { selectedPreloadTools } from '../engines/ohmyagent/preload.ts'
import { getExperts } from '../engines/ohmyagent/config.ts'
import { EngineRpcError } from '../engines/ohmyagent/rpc.ts'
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
import { scopeOf, type CapabilityScope, type CapabilitySessions } from '../capabilities/sessions.ts'
import { BUILTIN_DESIGN_EXPERT_ID } from '../builtin/design-expert-resource.ts'

// 会话资源协调：把账号资源目录、会话的资源选择和连接器解析组合成引擎的 resource_config，
// 负责激活时下发、变化时热更新、状态快照合并，以及把实际生效状态广播给客户端。
// LiveSession 上 resource* / connector* 字段只由这里读写。

type Resolved = Awaited<ReturnType<ResourceLibrary['resolveConnectors']>>
type Configuration = { model: string; modelConfig: EngineModelConfig & { thinking: ModelThinking } }
type Prepared = { expert: CompiledExpert | undefined; preferences: ResourcePreferences; preparationId: string }
type PreparedSession = Prepared & { resolved: Resolved; config: EngineResourceConfig; resolution: string }
/** 服务端对解析请求回 404：本地目录里某个 id 已在服务端删除或重建。目录只在启动时和每 5 分钟刷新，这期间就是过期的 */
const staleCatalog = (error: unknown): error is ApiError => error instanceof ApiError && error.status === 404
/** 引擎拒绝 resume：同一个 id 在它那边还活着或正在建（stdio.go handleSessionCreate） */
const strayInstance = (error: unknown): boolean => error instanceof EngineRpcError && /^Session already active: /.test(error.message)
/** 新建会话准备资源的总时限：加上引擎启动与 session/create，仍早于客户端 180 秒的请求超时 */
export const NEW_SESSION_PREPARATION_MS = 120_000
const PREPARATION_IDLE_MS = 30_000

class SkillPreparationError extends Error {
  readonly resourceId: string
  readonly missing: boolean
  /** removed：目录同步成功且确认不再列出；expert：这是本机专家的依赖，不在会话选择里，只能编辑专家移除 */
  constructor(resourceId: string, name: string, cause: unknown, context: { removed?: boolean; expert?: string } = {}) {
    const status = cause instanceof ApiError ? cause.status : undefined
    const missing = status === 404 || status === 410 || cause instanceof Error && cause.message.startsWith('skill_not_found')
    // 目录同步成功后确认删除的技能会被自动移出选择，走到这里的"找不到"说明目录没能同步
    const reason = missing ? '暂时无法使用：技能列表未能同步，无法确认它是否仍然存在，请检查网络后重试'
      : status === 0 ? '暂时无法使用：网络连接失败，请检查网络后重试'
      : status === 408 || status === 429 || status !== undefined && status >= 500 ? '暂时无法使用：服务暂时不可用，请稍后重试'
      : status === 401 ? '需要重新登录后使用'
      : status === 403 ? '暂无访问权限，请联系技能所有者或管理员'
      : cause instanceof Error && ['skill_checksum_mismatch', 'skill_version_changed'].includes(cause.message) ? '刚刚更新过，请重试'
      : '暂时无法使用，请重试'
    const message = context.removed && context.expert ? `专家「${context.expert}」依赖的技能「${name}」已被删除或不再对你可见，请在“设置 → 专家”中编辑该专家，移除这个技能后重试`
      : context.removed ? `技能「${name}」已被删除或不再对你可见`
      : `技能「${name}」${reason}`
    super(message, { cause })
    this.resourceId = resourceId
    this.missing = missing
  }
}

export interface SessionResourcesDeps {
  capabilities?: CapabilitySessions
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
  log(line: string): void
  decorateConfig?(s: LiveSession, config: EngineResourceConfig): Promise<EngineResourceConfig>
  preloadTools?(s: LiveSession, config: EngineResourceConfig): string[] | undefined
}

export class SessionResources {
  private readonly deps: SessionResourcesDeps
  private instanceSeq = 0
  private readonly appliedStamps = new WeakMap<LiveSession, string>()
  private readonly skillTasks = new Map<string, { controller: AbortController; version: number; task: Promise<void> }>()
  /** 最近一次成功解析的连接及其输入；新建/激活后的首轮热更新与更新后的复查在输入未变时直接复用，不再请求 resolve */
  private readonly resolvedFor = new WeakMap<LiveSession, { key: string; resolved: Resolved }>()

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

  preloadTools(config: EngineResourceConfig, scope: CapabilityScope): string[] {
    return selectedPreloadTools(config, this.deps.capabilities?.preloadTools(config, scope))
  }

  /** 按会话把在线能力装进配置；新建会话在拿到 ID 之前也能调用 */
  decorate(config: EngineResourceConfig, preferences: ResourcePreferences, scope: CapabilityScope): EngineResourceConfig {
    return this.deps.capabilities?.decorate(config, preferences, scope) ?? config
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
    if (!s.stored.resourcePreferences) {
      const preferences = this.library.capturePreferences()
      for (const id of Object.keys(preferences.enabled)) if (id.startsWith('skill/')) delete preferences.enabled[id]
      for (const id of s.stored.resourceIds ?? []) if (id.startsWith('skill/')) preferences.enabled[id] = true
      this.deps.writeState(s, { resourcePreferences: preferences, resourcePreferencesRevision: 1, skillSelectionVersion: 2, skillSelectionNeedsReview: s.stored.resourceIds === undefined })
    } else if (!s.stored.skillSelectionVersion) this.deps.writeState(s, { skillSelectionVersion: 2 })
    return s.stored.resourcePreferences!
  }

  state(s: LiveSession): SessionResourceState {
    const preferences = this.preferences(s)
    const expert = s.resourceExpert
    // 本机 MCP 读不出来不阻止会话，但要让界面知道这些服务没有生效
    const localIssues: ResourceIssue[] = this.deps.local.mcpError() ? [{ code: 'local_mcp_unreadable', blocking: false }] : []
    return { sessionId: s.stored.id, instance: s.resourceInstance ?? 0, snapshot: s.resourceSnapshot ?? null, updating: Boolean(s.resourceTask || this.skillTasks.has(s.stored.id)), error: s.skillPreparationError ?? s.resourceError ?? s.connectorError ?? (s.resourceTask ? undefined : this.ruleProblem(s)) ?? null, connectors: s.connectors, connectorIssues: localIssues.length ? [...(s.connectorIssues ?? []), ...localIssues] : s.connectorIssues,
      ...(expert ? { expert: { id: expert.id, name: expert.definition.name, description: expert.definition.description, skills: expert.skills, ruleIds: expert.definition.rule_ids, connectors: expert.definition.connectors, scope: expert.scope, origin: expert.origin, user: expert.user, ownership_type: expert.ownership_type } } : {}),
      skillPreparations: this.deps.resources?.skillStates(Object.keys(preferences.enabled).filter(id => preferences.enabled[id] && id.startsWith('skill/'))),
      skillSelectionNeedsReview: s.stored.skillSelectionNeedsReview,
      ...(s.removedSkills ? { removedSkills: s.removedSkills } : {}),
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
    if (s.skillPreparationError) await this.prepareSkills(s).then(() => this.queue(s)).catch(() => {})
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
    const skillChange = change.kind === 'skill_selection' || change.kind === 'resource' && change.id.startsWith('skill/')
    if (skillChange && this.deps.resources && !this.deps.resources.ready('skills')) await this.deps.resources.refresh(['skills'])
    const preferences = changeResourcePreferences(this.preferences(s), change)
    this.library.validateChange(change, s.resourceExpert)
    this.deps.writeState(s, { resourcePreferences: preferences, resourcePreferencesRevision: (s.stored.resourcePreferencesRevision ?? 1) + 1, skillSelectionVersion: 2, ...(change.kind === 'skill_selection' ? { skillSelectionNeedsReview: false } : {}) })
    s.connectorError = undefined
    if (skillChange) {
      this.skillTasks.get(s.stored.id)?.controller.abort()
      void this.prepareSkills(s).then(() => this.queue(s)).catch(() => this.notify(s))
      if (change.kind === 'resource' && !change.enabled) await this.queue(s)
      this.notify(s)
      return this.state(s)
    }
    const updating = this.queue(s)
    this.notify(s)
    await updating
    return this.state(s)
  }

  // ---------- 新建会话的资源准备 ----------

  /** 新建会话前：确定专家、初始选择并解析连接，登记一份准备期引用（成功后由调用方释放）。
   * 解析被服务端 404 拒绝说明目录过期：立即同步一次、按新目录重新准备再试一次；仍失败给可读提示。失败时这里自己释放引用 */
  async prepareNew(expertId: string | undefined, changes: unknown, deadline = Date.now() + NEW_SESSION_PREPARATION_MS): Promise<PreparedSession> {
    let prepared = await this.bounded(deadline, signal => this.prepare(expertId, changes, signal))
    try {
      return await this.resolvePrepared(prepared)
    } catch (error) {
      this.library.release(prepared.preparationId)
      if (!staleCatalog(error)) throw error
      await this.syncCatalogs()
      prepared = await this.bounded(deadline, signal => this.prepare(expertId, changes, signal))
      try {
        return await this.resolvePrepared(prepared)
      } catch (retryError) {
        this.library.release(prepared.preparationId)
        if (!staleCatalog(retryError)) throw retryError
        throw new Error(`所选资源已在服务端删除或变更（HTTP ${retryError.status}），请重新选择专家、技能、规则或工具凭证后再试`)
      }
    }
  }

  /** 新建前确认服务端专家（选模型需要它的清单），与 prepareNew 共用同一个截止时间 */
  prepareExpert(expertId: string, deadline: number): Promise<void> {
    const source = this.deps.resources
    if (!source) return Promise.resolve()
    return this.bounded(deadline, signal => source.ensureExpert(expertId, signal))
  }

  /** 新建会话的准备没有调用方可取消：下载进度续期空闲计时，另有总截止时间，超时即中止下载等待 */
  private async bounded<T>(deadline: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController()
    const timeout = new Error('资源准备超时，请检查网络后重试')
    const expire = () => controller.abort(timeout)
    let idle = setTimeout(expire, PREPARATION_IDLE_MS).unref()
    const total = setTimeout(expire, Math.max(0, deadline - Date.now())).unref()
    const progress = () => {
      clearTimeout(idle)
      idle = setTimeout(expire, PREPARATION_IDLE_MS).unref()
    }
    const packages = this.deps.resources?.packages
    packages?.on('changed', progress)
    let onAbort!: () => void
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(controller.signal.reason)
      controller.signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      return await Promise.race([run(controller.signal), aborted])
    } finally {
      clearTimeout(idle)
      clearTimeout(total)
      packages?.off('changed', progress)
      controller.signal.removeEventListener('abort', onAbort)
    }
  }

  private async prepare(expertId: string | undefined, changes: unknown, signal?: AbortSignal): Promise<Prepared> {
    const startedAt = Date.now()
    const hasRemoteSkill = (id: string) => id.startsWith('skill/server/')
    const needsSkills = Object.entries(this.deps.local.resourcePreferences().enabled).some(([id, enabled]) => enabled && hasRemoteSkill(id)) ||
      Array.isArray(changes) && changes.some(change => change?.kind === 'resource' && change.enabled && typeof change.id === 'string' && hasRemoteSkill(change.id) || change?.kind === 'skill_selection' && Array.isArray(change.ids) && change.ids.some((id: unknown) => typeof id === 'string' && hasRemoteSkill(id)))
    if (needsSkills && this.deps.resources && !this.deps.resources.ready('skills')) await this.deps.resources.refresh(['skills'])
    signal?.throwIfAborted()
    if (await this.prepareSelected({ ...this.library.capturePreferences(), enabled: {} }, expertId, signal)) this.refreshCatalogs()
    this.deps.log(`[session/new] resources.refreshCatalogs ${Date.now() - startedAt}ms`)
    const expert = this.library.expert(expertId)
    let preferences = this.library.capturePreferences(expert)
    // 新对话默认启用的技能可能已被删除或取消分享；设置页已看不到它，无法再关掉，这里跳过而不是让新建失败
    const source = this.deps.resources
    if (source?.ready('skills')) {
      const visible = new Set(source.serverSkills().map(skill => 'skill/server/' + skill.id))
      for (const id of Object.keys(preferences.enabled)) if (id.startsWith('skill/server/') && !visible.has(id)) {
        delete preferences.enabled[id]
        this.deps.log(`[session/new] skip unavailable default skill ${id}`)
      }
    }
    if (changes !== undefined) {
      if (!Array.isArray(changes) || changes.length > 1000) throw RequestError.invalidParams({ reason: 'invalid_resource_choices' })
      for (const change of changes) {
        preferences = changeResourcePreferences(preferences, change)
        this.library.validateChange(change, expert)
      }
    }
    if (await this.prepareSelected(preferences, expertId, signal)) this.refreshCatalogs()
    const preparationId = 'create-' + randomUUID()
    this.library.retain(preparationId, this.library.configuration(1, this.apiKey(), expert, preferences), expert)
    return { expert, preferences, preparationId }
  }

  private async prepareSelected(preferences: ResourcePreferences, expertId?: string, signal?: AbortSignal, onProgress?: () => void): Promise<boolean> {
    const source = this.deps.resources
    if (!source) return false
    let changed = false
    const previous = new Map(this.library.skills.map(s => [s.id, { path: s.path, enabled: s.enabled, version: s.version }]))
    signal?.throwIfAborted()
    const selected = new Set(Object.entries(preferences.enabled).filter(([id, enabled]) => enabled && id.startsWith('skill/server/')).map(([id]) => id.slice('skill/server/'.length)))
    const progress = new Map<string, { bytes: number; phase: number }>()
    const report = ({ items }: SkillPackagesChanged) => {
      const dependencies = expertId ? source.serverExperts().find(e => e.id === expertId)?.manifest?.skills : undefined
      for (const item of items) {
        const id = item.resourceId.slice('skill/server/'.length)
        const relevant = item.resourceId.startsWith('skill/server/') && (selected.has(id) || dependencies?.some(skill => skill.id === id)) || expertId && item.resourceId.startsWith('expert/' + expertId + '/')
        if (!relevant) continue
        const key = item.resourceId + '/' + item.packageVersion
        const old = progress.get(key) ?? { bytes: 0, phase: 0 }
        const bytes = Math.max(old.bytes, item.downloadedBytes ?? 0)
        const phase = Math.max(old.phase, item.status === 'ready' ? 2 : item.status === 'verifying' ? 1 : 0)
        progress.set(key, { bytes, phase })
        if (bytes > old.bytes || phase > old.phase) onProgress?.()
      }
    }
    const unsubscribe = () => { source.packages.off('changed', report) }
    if (onProgress) source.packages.on('changed', report)
    signal?.addEventListener('abort', unsubscribe, { once: true })
    try {
      if (selected.size && !source.ready('skills')) {
        await source.refresh(['skills'])
        signal?.throwIfAborted()
        if (!source.ready('skills')) throw new Error('skills_directory_unavailable')
        onProgress?.()
      }
      const expertDependencies = new Map<string, string>()
      if (expertId) {
        const local = getExperts(this.deps.profileDir).find(e => e.id === expertId)
        if (local) for (const id of local.skill_ids) {
          if (!id.startsWith('skill/server/')) continue
          const skillId = id.slice('skill/server/'.length)
          if (!selected.has(skillId)) expertDependencies.set(skillId, local.name)
          selected.add(skillId)
        }
        else if (expertId !== BUILTIN_DESIGN_EXPERT_ID) { changed = !source.expertPrepared(expertId) || !this.library.experts.some(e => e.id === expertId && e.enabled && !e.error); await source.ensureExpert(expertId, signal) }
      }
      await Promise.all([...selected].map(async id => {
        try { await source.ensureSkill(id, signal) }
        catch (error) {
          signal?.throwIfAborted()
          // 历史选择可能不在内存目录里；ensureSkill 失败前会刷新目录，名字要在这之后才查得到
          const name = source.skillName(id) ?? (expertId ? this.library.expertSkillName(expertId, 'skill/server/' + id) : undefined) ?? id
          throw new SkillPreparationError('skill/server/' + id, name, error, { removed: source.skillsConfirmed() && !source.skillListed(id), expert: expertDependencies.get(id) })
        }
      }))
      signal?.throwIfAborted()
      for (const skill of source.serverSkills()) if (selected.has(skill.id)) {
        const old = previous.get('skill/server/' + skill.id)
        if (!old?.enabled || old.path !== skill.package_dir || old.version !== skill.version) changed = true
      }
      return changed
    } finally {
      unsubscribe()
      signal?.removeEventListener('abort', unsubscribe)
    }
  }

  /** 活动会话保留专家快照；恢复时按当前目录版本匹配专家及依赖索引。 */
  private preparationExpert(s: LiveSession): string | undefined {
    return isActive(s) && s.resourceExpert ? undefined : s.stored.expertId
  }

  /** 已准备且已发布到资源目录的同一版本，不必为下一条消息重新排队。 */
  needsPreparation(s: LiveSession): boolean {
    if (this.skillTasks.has(s.stored.id)) return true
    const source = this.deps.resources
    if (!source) return false
    const selected = new Set(Object.entries(this.preferences(s).enabled).filter(([, enabled]) => enabled).map(([id]) => id))
    const expertId = this.preparationExpert(s)
    if (expertId) {
      const expert = this.library.experts.find(item => item.id === expertId)
      if (!expert?.enabled || expert.error) return true
      if (expert.server) {
        if (!source.expertPrepared(expertId)) return true
      } else for (const id of expert.definition.skill_ids) selected.add(id)
    }
    const prepared = new Map(this.library.skills.map(skill => [skill.id, skill]))
    return [...selected].some(id => {
      if (!id.startsWith('skill/server/')) return false
      const skill = prepared.get(id)
      return !skill?.enabled || Boolean(skill.error) || !source.skillPrepared(id.slice('skill/server/'.length), skill)
    })
  }

  /** A message waits only for its own explicit choices; browsing never calls this. */
  async prepareSkills(s: LiveSession, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    this.preferences(s)
    if (s.stored.skillSelectionNeedsReview) throw new Error('旧会话未记录技能选择，请在技能菜单确认本次使用的技能')
    if (!this.needsPreparation(s)) { s.skillPreparationError = undefined; return }
    const version = s.stored.resourcePreferencesRevision ?? 1
    let pending = this.skillTasks.get(s.stored.id)
    if (!pending || pending.version !== version || pending.controller.signal.aborted) {
      pending?.controller.abort()
      const controller = new AbortController()
      const timeout = new Error('会话资源准备超时，请重试或在技能菜单检查本次选择')
      const expire = () => controller.abort(timeout)
      let timer = setTimeout(expire, 30_000).unref()
      const deadline = setTimeout(expire, 5 * 60_000).unref()
      const progress = () => {
        if (controller.signal.aborted) return
        clearTimeout(timer)
        timer = setTimeout(expire, 30_000).unref()
      }
      let onAbort: () => void
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(controller.signal.reason)
        controller.signal.addEventListener('abort', onAbort, { once: true })
      })
      s.skillPreparationError = undefined
      const entry = { controller, version, task: undefined as unknown as Promise<void> }
      // 选择里有目录已确认删除的技能时先移出，版本随之前进；目录没同步成功则保留选择
      const prune = async (verify: boolean) => {
        if (await this.removeMissingSkills(s, verify, controller.signal)) entry.version = s.stored.resourcePreferencesRevision ?? 1
      }
      const run = async () => {
        await prune(true)
        try { return await this.prepareSelected(this.preferences(s), this.preparationExpert(s), controller.signal, progress) }
        catch (error) {
          // 下载时才发现被删（目录已在 ensureSkill 里重新同步）：移出后再准备一次
          if (!(error instanceof SkillPreparationError && error.missing)) throw error
          this.deps.log(`session ${s.stored.id}: skill preparation failed (${error.resourceId}): ${String(error.cause)}`)
          const before = entry.version
          await prune(false)
          if (entry.version === before) throw error
          return await this.prepareSelected(this.preferences(s), this.preparationExpert(s), controller.signal, progress)
        }
      }
      // Old sessions can retain many skills. Their own download/preparation progress
      // renews the idle budget, while a total deadline still bounds the whole attempt.
      // Cancelling this waiter leaves packages needed by other sessions alone.
      const task = Promise.race([run(), aborted]).then(changed => {
        controller.signal.throwIfAborted()
        if (!this.deps.current(s) || this.deps.closing()) return
        if (changed) { this.refreshCatalogs(); this.deps.broadcast(M.configChanged.name, {}) }
      }).catch(error => {
        if ((!controller.signal.aborted || error === timeout) && this.deps.current(s) && entry.version === (s.stored.resourcePreferencesRevision ?? 1)) {
          const skill = error instanceof SkillPreparationError
          this.deps.log(`session ${s.stored.id}: resource preparation failed${skill ? ' (' + error.resourceId + ')' : ''}: ${String(skill ? error.cause : error)}`)
          s.skillPreparationError = error === timeout ? timeout.message : skill ? error.message : error instanceof Error && error.message === 'skills_directory_unavailable' ? '技能列表暂时无法加载，请检查网络连接后重试' : '对话资源暂时无法加载，请重试'
          controller.abort(error)
          throw new Error(s.skillPreparationError, { cause: error })
        }
        controller.abort(error)
        throw error
      }).finally(() => {
        clearTimeout(timer)
        clearTimeout(deadline)
        controller.signal.removeEventListener('abort', onAbort)
      })
      entry.task = task
      pending = entry
      this.skillTasks.set(s.stored.id, pending)
      void task.finally(() => {
        if (this.skillTasks.get(s.stored.id)?.task === task) { this.skillTasks.delete(s.stored.id); this.notify(s) }
      }).catch(() => {})
    }
    if (!signal) return pending.task
    signal.throwIfAborted()
    const abort = () => pending!.controller.abort(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    try { await pending.task } finally { signal.removeEventListener('abort', abort) }
  }

  /**
   * 把目录已确认不再列出的服务端技能移出会话选择。只剩一个 ID 的选择无法让用户自己识别和取消，
   * 所以自动清除；但只认同步成功的目录：verify 时先重新拉一次，拉取失败（网络或服务端问题）就保留选择。
   */
  private async removeMissingSkills(s: LiveSession, verify: boolean, signal?: AbortSignal): Promise<boolean> {
    const source = this.deps.resources
    const missing = () => Object.keys(s.stored.resourcePreferences?.enabled ?? {}).filter(id => id.startsWith('skill/server/') && !source!.skillListed(id.slice('skill/server/'.length)))
    if (!source || !missing().length) return false
    if (verify) {
      await source.refresh(['skills'])
      signal?.throwIfAborted()
    }
    const removed = missing()
    if (!source.skillsConfirmed() || !removed.length || !this.deps.current(s) || this.deps.closing()) return false
    const preferences = this.preferences(s)
    const enabled = { ...preferences.enabled }
    for (const id of removed) delete enabled[id]
    this.deps.writeState(s, { resourcePreferences: { ...preferences, enabled }, resourcePreferencesRevision: (s.stored.resourcePreferencesRevision ?? 1) + 1 })
    this.deps.log(`session ${s.stored.id}: removed skills no longer in the directory: ${removed.join(', ')}`)
    // 只有启用中的选择会影响对话，值得告诉用户；关着的残留静默清理
    const noticed = removed.filter(id => preferences.enabled[id])
    if (noticed.length) s.removedSkills = { notice: randomUUID(), at: Date.now(), skills: noticed.map(id => ({ id, name: source.skillName(id.slice('skill/server/'.length)) })) }
    return true
  }

  /** 解析连接器并生成首个 resource_config；阻塞性问题直接抛错 */
  private async resolvePrepared(prepared: Prepared): Promise<PreparedSession> {
    const { preparationId, expert, preferences } = prepared
    const startedAt = Date.now()
    const catalog = this.library.revision
    const resolved = await this.library.resolveConnectors(preferences, expert)
    this.deps.log(`[session/new] resources.resolveConnectors ${Date.now() - startedAt}ms`)
    const connectionError = this.connectorProblem(resolved.issues)
    if (connectionError) throw new Error(connectionError)
    const bound = { ...preferences, connector_bindings: resolved.bindings }
    const resolution = this.resolutionKey(bound, expert, catalog)
    await this.deps.capabilities?.ready()
    // 能力在会话拿到 ID 和工作目录之后再装（newSession），这里只是账号资源
    const config = this.library.configuration(1, this.apiKey(), expert, bound, resolved.connectors)
    this.library.retain(preparationId, config, expert)
    return { ...prepared, preferences: bound, resolved, config, resolution }
  }

  /** 新建成功：登记会话的资源字段并接收引擎返回的首个快照 */
  adopt(s: LiveSession, expert: CompiledExpert | undefined, resolved: Resolved, config: EngineResourceConfig, snapshot: ResourceSnapshot | undefined, resolution?: string): void {
    if (resolution && !resolved.issues.some(issue => issue.blocking)) this.resolvedFor.set(s, { key: resolution, resolved })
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
    await this.prepareSkills(s)
    let preferences = this.preferences(s)
    let expert = this.library.expert(s.stored.expertId)
    s.resourceExpert = expert
    this.library.retain(s.stored.id, this.library.configuration((s.stored.resourceRevision ?? 0) + 1, this.apiKey(), expert, preferences), expert)
    let resolved: Resolved
    let catalog = this.library.revision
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
        catalog = this.library.revision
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
    await this.deps.capabilities?.ready()
    const baseConfig = this.library.configuration((s.stored.resourceRevision ?? 0) + 1, this.apiKey(), expert, preferences, resolved.connectors)
    let resourceConfig = this.decorate(baseConfig, preferences, scopeOf(s))
    if (this.deps.decorateConfig) resourceConfig = await this.deps.decorateConfig(s, resourceConfig)
    const instance = s.resourceInstance = ++this.instanceSeq
    s.resourceSnapshot = undefined
    // 激活按 meta 里已生效的 revision 起算，之前那个引擎实例上发过的尝试不再计入
    s.resourceAttempt = undefined
    this.clearPending(s)
    this.library.retain(s.stored.id, resourceConfig, expert)
    try {
      await this.deps.capabilities?.prepare(s, resourceConfig, Boolean(configuration.modelConfig.supports_images))
      const create = () => engine.createSession({ cwd: s.stored.cwd, resume: s.stored.id, permissionMode: s.stored.mode as PermissionMode, ...configuration, expertId: s.stored.expertId, resourceConfig, preloadTools: this.deps.preloadTools?.(s, resourceConfig) ?? this.preloadTools(resourceConfig, scopeOf(s)) })
      let r: EngineSession
      try { r = await create() }
      catch (error) {
        if (!strayInstance(error)) throw error
        // 引擎里有一个运行时不知道的实例。运行时的记录才是权威：销毁它重来，而不是接手一个资源配置不明的实例。
        // 引擎适配器会替超时放弃的创建善后，所以走到这里说明还有别的路径在漏，留下日志
        this.deps.log(`session ${s.stored.id}: engine holds an instance the runtime does not track; destroying it before resuming`)
        await engine.destroySession(s.stored.id).catch(() => {})
        r = await create()
      }
      if (this.deps.closing() || !this.deps.current(s) || s.resourceInstance !== instance) {
        await engine.destroySession(r.sessionId).catch(() => {})
        throw new Error('Session closed during activation')
      }
      setPhase(s, 'ready')
      s.capabilitySupportsImages = Boolean(configuration.modelConfig.supports_images)
      s.resourceExpert = expert
      s.resourceError = undefined
      s.resourceSignature = this.fingerprint(resourceConfig)
      this.deps.writeState(s, { expertId: r.expertId, resourceRevision: resourceConfig.revision, resourceIds: this.ids(resourceConfig) })
      if (r.resources) this.accept(s, r.resources)
      await this.deps.capabilities?.commit(s, resourceConfig, Boolean(configuration.modelConfig.supports_images))
      if (!resolved.issues.some(issue => issue.blocking)) this.resolvedFor.set(s, { key: this.resolutionKey({ ...preferences, connector_bindings: resolved.bindings }, expert, catalog), resolved })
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
    const stamp = this.configurationStamp(s)
    if (!s.resourceTask && !s.resourcePending && !s.resourceError && !s.connectorError && !this.ruleProblem(s) && this.appliedStamps.get(s) === stamp) return Promise.resolve()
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
          await this.deps.capabilities?.ready()
          if (!current()) return
          // 失败后保留的请求只在选择与目录都没动过时原样重试。用户改了开关就必须作废：
          // 否则重试会一直发那份出错的配置，而"关掉出错的资源"这个自救操作永远发不出去。
          const stamp = this.pendingStamp(s)
          const previous = s.resourcePendingStamp
          if (s.resourcePending && (previous?.preferences !== stamp.preferences || previous?.catalog !== stamp.catalog || previous?.capabilities !== stamp.capabilities)) this.clearPending(s, true)
          let config = s.resourcePending
          if (!config) {
            const preferences = structuredClone(this.preferences(s)), version = s.stored.resourcePreferencesRevision, catalogVersion = this.library.revision
            let resolved: Resolved
            const key = this.resolutionKey(preferences, s.resourceExpert, catalogVersion), reusable = this.resolvedFor.get(s)
            try {
              resolved = reusable?.key === key ? reusable.resolved : await this.library.resolveConnectors(preferences, s.resourceExpert)
              // 有阻塞问题的结果不复用：重新授权等服务端变化要靠下一次解析发现
              if (resolved.issues.some(issue => issue.blocking)) this.resolvedFor.delete(s)
              else this.resolvedFor.set(s, { key, resolved })
            } catch {
              this.resolvedFor.delete(s)
              resolved = { connectors: [], issues: [{ code: 'resolution_failed', blocking: true }], bindings: preferences.connector_bindings }
            }
            if (!current()) return
            if (version !== s.stored.resourcePreferencesRevision || catalogVersion !== this.library.revision) { s.resourceWanted = true; continue }
            this.rememberConnections(s, resolved)
            const base = this.library.configuration(this.nextRevision(s), this.apiKey(), s.resourceExpert, this.preferences(s), resolved.connectors)
            config = this.decorate(base, this.preferences(s), scopeOf(s))
          }
          if (this.deps.decorateConfig) config = await this.deps.decorateConfig(s, config)
          const signature = this.fingerprint(config)
          if (signature === s.resourceSignature && !s.resourceError && !retryRules) {
            await this.deps.capabilities?.commit(s, config, Boolean(s.stored.model && this.deps.models.runtimeConfig(s.stored.model, s.stored.thinking ?? null)?.supports_images))
            continue
          }
          retryRules = false
          s.resourcePending = config
          s.resourcePendingStamp = this.pendingStamp(s)
          s.resourceAttempt = Math.max(s.resourceAttempt ?? 0, config.revision)
          this.library.retain(s.stored.id, config, s.resourceExpert)
          const supportsImages = Boolean(s.stored.model && this.deps.models.runtimeConfig(s.stored.model, s.stored.thinking ?? null)?.supports_images)
          await this.deps.capabilities?.prepare(s, config, supportsImages)
          await engine.updateResources(s.stored.id, config)
          if (!current()) return
          await this.deps.capabilities?.commit(s, config, supportsImages)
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
                await this.deps.capabilities?.commit(s, pending, Boolean(s.stored.model && this.deps.models.runtimeConfig(s.stored.model, s.stored.thinking ?? null)?.supports_images))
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
      if (current() && !s.resourceError && !s.connectorError && stamp === this.configurationStamp(s)) this.appliedStamps.set(s, stamp)
      this.notify(s)
    })
    s.resourceTask = task
    this.notify(s)
    return task
  }

  // ---------- 生命周期钩子 ----------

  /** 引擎退出：实例作废，引用释放，等重新激活 */
  onEngineExit(s: LiveSession): void {
    this.appliedStamps.delete(s)
    this.resolvedFor.delete(s)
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
    this.appliedStamps.delete(s)
    this.resolvedFor.delete(s)
    this.skillTasks.get(s.stored.id)?.controller.abort()
    this.skillTasks.delete(s.stored.id)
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

  /** 连接解析的全部输入：会话选择（含凭证绑定）、专家版本与目录执行版本 */
  private resolutionKey(preferences: ResourcePreferences, expert: CompiledExpert | undefined, catalog: number): string {
    return createHash('sha256').update(JSON.stringify([preferences, expert?.id, expert?.version, catalog])).digest('hex')
  }

  private fingerprint(config: EngineResourceConfig): string {
    return createHash('sha256').update(JSON.stringify({ ...config, revision: 0 })).digest('hex')
  }

  private configurationStamp(s: LiveSession): string {
    return createHash('sha256').update(JSON.stringify([this.pendingStamp(s), this.apiKey(), this.deps.capabilities?.summary()])).digest('hex')
  }

  /** 保留的请求是按哪一版选择与目录算出来的 */
  private pendingStamp(s: LiveSession): { preferences: number; catalog: number; capabilities?: number } {
    return { preferences: s.stored.resourcePreferencesRevision ?? 1, catalog: this.library.revision, ...(this.deps.capabilities ? { capabilities: this.deps.capabilities.revision } : {}) }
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
