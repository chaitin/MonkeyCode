import { resourcePresentation } from '@monkeyai/protocol/resource-ownership'
import { resourceFolder, resourceRoot } from '../store/resource-paths.ts'
import { legacyPackageVersions, packageVersion, publishPackage } from '../store/resource-package.ts'
import { createHash } from 'node:crypto'
import { existsSync, rmSync, rmdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import type { AgentConnector, ResourceCategory, ResourceOrigin, ResourceOwnership, ResourceIssue, ConversationRule, ExpertSummary, LocalExpertDefinition, ResourcePreferenceChange, ResourcePreferences, ResourceSnapshot } from '@monkeyai/protocol'
import type { EngineMcpServer, EngineResourceConfig, EngineResourceRef } from '../engines/types.ts'
import { getExperts, getMySkills, migrateLocalSkill, skillMeta } from '../engines/ohmyagent/config.ts'
import { validateResourcePreferences, type LocalConfig } from '../store/local-config.ts'
import { readSkillEntries, skillFingerprint } from '../store/skill-package.ts'
import type { ZipEntry } from '../store/zip.ts'
import { readJson, writeJson } from '../store/files.ts'
import { ruleFilePath, syncRuleFiles } from '../store/rule-files.ts'
import { connectorName, connectorDefaultEnabled, isCallableConnector, type AgentRule, type ResourceSync } from './resources.ts'
import type { CapabilityExpert } from '../capabilities/sessions.ts'
import { loadCapabilityExpert, type LoadedExpert } from './capability-experts.ts'

export interface CompiledSkill extends EngineResourceRef, ResourceOwnership { name: string; description: string; commandName?: string; invokable?: boolean; error?: string }
export interface CompiledExpert extends EngineResourceRef, ResourceOwnership {
  definition: LocalExpertDefinition
  skills: ExpertSummary['skills']
  server: boolean
  /** 由哪项在线能力带来（清单的 provides.experts）；这类专家不经服务端准备 */
  capability?: string
  error?: string
}
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
export const serverSkillId = (id: string) => 'skill/server/' + id
export const serverChoiceId = (name: string) => 'mcp/' + name

/**
 * 没有明确选择时一条规则用不用。必选规则不走这里——它们在 `selectedRules` 里恒定生效。
 * 团队规则默认开启，用户可在设置里改掉新会话的默认，或在单个会话里关掉；
 * 个人规则默认跟随当前专家引用的规则。
 */
const ruleDefault = (rule: ConversationRule, expert?: CompiledExpert): boolean =>
  rule.source === 'team' || Boolean(expert?.definition.rule_ids.includes(rule.referenceId))

interface CachedPackage { fingerprint: string; entries: ZipEntry[]; version: string; bytes: number }
interface CachedExpert { key: string; version: string; skills: ExpertSummary['skills'] }
/** 缓存总量上限；超过后按最久未用淘汰 */
const PACKAGE_CACHE_BYTES = 64 * 1024 * 1024

/** Account resource packages, passed directly to the engine. Leases protect versions during preparation. */
export class ResourceLibrary {
  /** 执行内容版本：只有会影响会话 resource_config 或连接解析的输入变化时才前进 */
  revision = 0
  private contentKey = ''
  skills: CompiledSkill[] = []
  rules: ConversationRule[] = []
  experts: CompiledExpert[] = []
  private known = new Set<string>()
  private current = new Set<string>()
  /** 已读取过的包：路径 → 文件指纹、内容与版本。刷新时只比对指纹，没变化不重读不重哈希 */
  private readonly packages = new Map<string, CachedPackage>()
  private cachedBytes = 0
  /** 持久化专家编译索引：定义和依赖版本没变时，跨重启复用已发布的包。 */
  private readonly expertVersions = new Map<string, CachedExpert>()
  private expertIndex = ''
  readonly stats = { packageReads: 0, packageHits: 0, expertPacks: 0 }
  private leases = new Map<string, { paths: Set<string>; config?: EngineResourceConfig }>()
  private readonly sessionSources = new Map<string, Set<string>>()
  private readonly root: string
  private readonly ledger: string
  private readonly profileDir: string
  private readonly local: LocalConfig
  private readonly source: ResourceSync | null
  private readonly capabilityExperts: () => CapabilityExpert[]
  private readonly log?: (line: string) => void
  /** 能力专家包按目录与工具集缓存：包有 16 MB，每次刷新重读不值 */
  private readonly loadedExperts = new Map<string, { fingerprint: string; loaded: LoadedExpert }>()

  constructor(profileDir: string, local: LocalConfig, source: ResourceSync | null, capabilityExperts: () => CapabilityExpert[] = () => [], log?: (line: string) => void) {
    this.profileDir = profileDir
    this.local = local
    this.source = source
    this.capabilityExperts = capabilityExperts
    this.log = log
    this.root = resourceRoot(profileDir)
    this.ledger = join(this.root, '.resource-versions.json')
    const experts = readJson<Record<string, CachedExpert>>(join(this.root, 'experts', '.compiled.json')) ?? {}
    for (const [id, value] of Object.entries(experts)) {
      if (value && typeof value.key === 'string' && /^[a-f0-9]{64}$/.test(value.version) && Array.isArray(value.skills) && value.skills.every(skill => skill && typeof skill.id === 'string' && typeof skill.name === 'string' && typeof skill.description === 'string')) this.expertVersions.set(id, value)
    }
    this.expertIndex = JSON.stringify(Object.fromEntries(this.expertVersions))
    for (const [id, paths] of Object.entries(readJson<Record<string, string[]>>(join(this.root, '.session-resource-versions.json')) ?? {})) {
      if (Array.isArray(paths)) this.sessionSources.set(id, new Set(paths.filter(path => typeof path === 'string' && this.owned(join(this.root, path))).map(path => join(this.root, path))))
    }
    for (const path of readJson<string[]>(this.ledger) ?? []) {
      if (typeof path === 'string' && this.owned(join(this.root, path))) this.known.add(join(this.root, path))
    }
  }

  private owned(path: string): boolean {
    const rel = relative(resolve(this.root), resolve(path)).split('\\').join('/')
    return /^(?:skills|experts)\/(?:team|user|shared)\/(?:local\/)?[a-zA-Z0-9_-]{1,128}\/[a-f0-9]{64}$/.test(rel) ||
      /^experts\/(?:team|user|shared)\/[a-zA-Z0-9_-]{1,128}\/skills\/[a-zA-Z0-9_-]{1,128}\/[a-f0-9]{64}$/.test(rel)
  }

  /** 远端不可变包按版本复用；本机源在显式刷新时检查文件指纹。 */
  private packageFiles(path: string, immutableVersion?: string): { entries: ZipEntry[]; version: string } {
    const fingerprint = immutableVersion ? 'server:' + immutableVersion : skillFingerprint(path)
    const cached = this.packages.get(path)
    if (cached && cached.fingerprint === fingerprint) {
      this.stats.packageHits++
      // 刷新插入顺序，淘汰时先丢最久没用的
      this.packages.delete(path)
      this.packages.set(path, cached)
      return cached
    }
    this.stats.packageReads++
    const entries = readSkillEntries(path)
    const version = packageVersion(entries)
    const bytes = entries.reduce((total, entry) => total + entry.data.length, 0)
    if (cached) this.cachedBytes -= cached.bytes
    this.packages.delete(path)
    if (bytes <= PACKAGE_CACHE_BYTES) {
      this.packages.set(path, { fingerprint, entries, version, bytes })
      this.cachedBytes += bytes
      for (const [key, entry] of this.packages) {
        if (this.cachedBytes <= PACKAGE_CACHE_BYTES) break
        this.packages.delete(key)
        this.cachedBytes -= entry.bytes
      }
    }
    return { entries, version }
  }

  private publish(kind: 'skills' | 'experts', id: string, files: ZipEntry[], category: ResourceCategory, origin: ResourceOrigin, version?: string): { path: string; version: string } {
    const published = publishPackage(resourceFolder(this.profileDir, kind, category, id, origin), files, version)
    this.known.add(published.path)
    this.current.add(published.path)
    return published
  }

  refresh(): void {
    const nextPaths = new Set<string>(this.source?.packagePaths() ?? [])
    this.current = nextPaths
    for (const path of [...nextPaths, ...(this.source?.retiredPackagePaths() ?? [])]) if (this.owned(path)) this.known.add(path)
    this.rules = (this.source?.serverRules() ?? []).map(rule => ({ id: 'rule/server/' + rule.id, referenceId: rule.id,
      name: rule.name, content: rule.content, ownership_type: rule.ownership_type, user: rule.user, revision: rule.revision, ...resourcePresentation(rule, this.source?.userId), source: rule.ownership_type === 'user' ? 'personal' : 'team', required: rule.required }))
    if (this.local.myRules().trim()) this.rules.push({ id: 'rule/local/my-rules', referenceId: 'local/my-rules', name: '我的规则', content: this.local.myRules(), source: 'personal', origin: 'local', scope: 'mine', required: false })
    syncRuleFiles(this.profileDir, this.rules, !this.source || this.source.rulesReady())
    this.skills = (this.source?.serverSkills() ?? []).filter(s => this.source!.skillPrepared(s.id)).map(s => {
      return { id: serverSkillId(s.id), path: s.package_dir ?? join(this.root, '.unavailable', hash(s.id + '/' + s.version)),
        ...resourcePresentation(s, this.source?.userId), ownership_type: s.ownership_type, user: s.user, shared_users: s.shared_users, revision: s.revision, version: s.version ?? 'unavailable', name: s.name, description: s.description, commandName: s.command_name, invokable: s.invokable,
        enabled: Boolean(s.package_dir) }
    })
    for (const skill of getMySkills(this.profileDir)) {
      try {
        const { entries: files, version } = this.packageFiles(skill.path)
        const meta = skillMeta(files.find(f => f.name === 'SKILL.md')!.data.toString('utf8'))
        let current = skill
        if (version !== skill.version) {
          // 旧版本按 localeCompare 排序算版本号：内容没变就换成新版本号重新发布一份；旧目录没有会话再用时由回收清掉
          if (!legacyPackageVersions(files).includes(skill.version)) {
            this.log?.(`本机技能 ${skill.name} 的包内容与记录的版本不符（可能被改动过，或是在另一种系统语言下导入的旧版本）：请重新导入`)
            throw new Error('Local skill version was modified')
          }
          current = migrateLocalSkill(skill, files)
          this.known.add(skill.path)
        }
        this.current.add(current.path)
        this.known.add(current.path)
        this.skills.push({ ...current, ...meta, commandName: meta.name, enabled: true })
      } catch {
        this.skills.push({ ...skill, path: join(this.root, '.unavailable', hash(skill.id)), version: 'unavailable', enabled: true, error: 'skill_package_unavailable' })
      }
    }
    const skillPackages = new Map(this.skills.filter(s => !s.error).map(s => [s.id, s]))
    const rules = new Map<string, Pick<AgentRule, 'id' | 'content'>>((this.source?.serverRules() ?? []).map(r => [r.id, r]))
    if (this.local.myRules().trim()) rules.set('local/my-rules', { id: 'local/my-rules', content: this.local.myRules() })

    const definitions: { definition: LocalExpertDefinition; available: boolean; server: boolean; ownership: ResourceOwnership; rules: Map<string, Pick<AgentRule, 'id' | 'content'>> }[] = []
    for (const expert of this.source?.serverExperts() ?? []) {
      const m = expert.manifest
      definitions.push({ definition: {
        id: expert.id, name: expert.name, description: expert.description, prompt: m?.prompt ?? '', default_model: m?.default_model_id ?? '',
        builtin_tools: {}, skill_ids: (m?.skills ?? []).map(s => serverSkillId(s.id)), rule_ids: (m?.rules ?? []).map(r => r.id),
        connectors: (m?.connectors ?? []).map(c => ({ connector_id: c.id, required: c.required ?? false, tool_allowlist: c.tool_allowlist ?? [], tool_denylist: c.tool_denylist ?? [] })),
      }, available: expert.available && expert.prepared, server: true, ownership: { ...resourcePresentation(expert, this.source?.userId), ownership_type: expert.ownership_type, user: expert.user, shared_users: expert.shared_users }, rules: new Map((m?.rules ?? []).map(r => [r.id, r])) })
    }
    const ids = new Set(definitions.map(e => e.definition.id))
    for (const definition of getExperts(this.profileDir)) {
      if (ids.has(definition.id)) throw new Error('Duplicate expert ID: ' + definition.id)
      definitions.push({ definition, available: true, server: false, ownership: { scope: 'mine', origin: 'local' }, rules })
    }
    this.experts = definitions.map(({ definition: d, available, server, ownership, rules }) => {
      const enabled = available
      const skills: ExpertSummary['skills'] = []
      try {
        if (!available) throw new Error('expert_unavailable')
        const files: ZipEntry[] = [{ name: 'agents/expert.md', data: Buffer.from(d.prompt) }]
        // 编包输入的指纹：定义本身 + 私有规则正文 + 每个技能包的版本。它们不变，包内容就不变。
        const inputs: string[] = []
        // Visible rules use resource_config.rules so personal rules remain selectable.
        // Private, expert-only rules remain part of the expert's own instructions.
        const conversationRuleIds = new Set([...this.rules.map(r => r.referenceId), 'local/my-rules'])
        const ruleRefs = d.rule_ids.filter(id => !conversationRuleIds.has(id)).map((id, index) => {
          const rule = rules.get(id)
          if (!rule) throw new Error('expert_rule_unavailable')
          const path = 'rules/' + index + '.md'
          files.push({ name: path, data: Buffer.from(rule.content) })
          inputs.push(hash(rule.content))
          return { name: 'rule/' + id, path }
        })
        const dependencies = d.skill_ids.map(id => {
          const remote = server ? this.source?.expertSkillPackages().find(s => s.expert_id === d.id && serverSkillId(s.id) === id) : undefined
          const skill = server ? undefined : skillPackages.get(id)
          const path = remote?.package_dir ?? skill?.path
          const version = remote?.package_sha256 ?? skill?.version
          if (!path || !version) throw new Error('expert_skill_unavailable')
          return { path, version, immutable: Boolean(remote || skill?.origin === 'server') }
        })
        const key = JSON.stringify([d, inputs, ownership.scope, ownership.origin, dependencies])
        const remembered = this.expertVersions.get(d.id)
        const path = remembered && join(resourceFolder(this.profileDir, 'experts', ownership.scope!, d.id, ownership.origin!), remembered.version)
        // Directory changes compare identities/versions. Unchanged experts reuse the
        // published package, including after a runtime restart, without walking dependencies.
        if (remembered?.key === key && path && existsSync(path)) {
          this.known.add(path)
          this.current.add(path)
          return { id: d.id, path, version: remembered.version, ...ownership, definition: d, skills: remembered.skills, server, enabled }
        }
        const skillRefs = dependencies.map((dependency, index) => {
          const path = 'skills/' + index
          const { entries: contents } = this.packageFiles(dependency.path, dependency.immutable ? dependency.version : undefined)
          const meta = skillMeta(contents.find(f => f.name === 'SKILL.md')!.data.toString('utf8'))
          skills.push({ id: d.skill_ids[index], name: meta.name, description: meta.description, invokable: meta.invokable })
          files.push(...contents.map(f => ({ ...f, name: path + '/' + f.name })))
          return { path }
        })
        const manifest = { schema_version: 1, id: d.id, name: d.name, description: d.description, category: d.category, tags: d.tags,
          prompt_file: 'agents/expert.md', default_model: d.default_model, builtin_tools: d.builtin_tools,
          rules: ruleRefs, skills: skillRefs, connector_providers: d.connectors.map(c => ({ identifier: c.connector_id, required: c.required ?? false, tool_filter: { whitelist: c.tool_allowlist ?? [], blacklist: c.tool_denylist ?? [] } })) }
        files.push({ name: 'expert.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n') })
        // 输入指纹没变就沿用上次的版本号，跳过对整包字节的重新哈希；版本目录被回收过也能按同一版本重建
        if (remembered?.key !== key) this.stats.expertPacks++
        const published = this.publish('experts', d.id, files, ownership.scope!, ownership.origin!, remembered?.key === key ? remembered.version : undefined)
        this.expertVersions.set(d.id, { key, version: published.version, skills })
        return { id: d.id, ...published, ...ownership, definition: d, skills, server, enabled }
      } catch (error) {
        return { id: d.id, ...ownership, path: join(this.root, '.unavailable', hash(d.id)), version: 'unavailable', definition: d, skills, server, enabled: false, error: (error as Error).message }
      }
    })
    for (const source of this.capabilityExperts()) {
      // 能力的专家不能顶掉账号里同 ID 的专家
      if (this.experts.some(expert => expert.id === source.id)) continue
      try {
        const loaded = this.capabilityExpert(source)
        this.experts.push({ id: source.id, ...this.publish('experts', source.id, loaded.files, 'team', 'local'), scope: 'team', origin: 'local', definition: loaded.definition, skills: loaded.skills, server: false, capability: source.capability, enabled: true })
      } catch (error) {
        this.experts.push({ id: source.id, scope: 'team', origin: 'local', path: join(this.root, '.unavailable', hash(source.id)), version: 'unavailable', definition: { id: source.id, name: source.id, description: '', prompt: '', default_model: '', builtin_tools: {}, skill_ids: [], rule_ids: [], connectors: [] }, skills: [], server: false, capability: source.capability, enabled: false, error: (error as Error).message })
      }
    }
    if (!this.source || this.source.ready('experts')) {
      const currentIds = new Set(definitions.map(item => item.definition.id))
      for (const id of this.expertVersions.keys()) if (!currentIds.has(id)) this.expertVersions.delete(id)
    }
    // 目录内容没变时不前进版本，避免定时刷新让所有活动会话重新解析连接
    const contentKey = hash(JSON.stringify([this.rules, this.skills, this.experts, this.source?.connectors() ?? [], this.source?.serverExperts().map(e => [e.id, e.version, e.available, e.issues]) ?? [], this.local.mcpConfig()]))
    if (contentKey !== this.contentKey) { this.contentKey = contentKey; this.revision++ }
    const index = JSON.stringify(Object.fromEntries(this.expertVersions))
    if (index !== this.expertIndex) {
      writeJson(join(this.root, 'experts', '.compiled.json'), Object.fromEntries(this.expertVersions))
      this.expertIndex = index
    }
    this.collect()
  }

  /** 读能力专家包；目录里文件的大小与修改时间都没变就用上次读的 */
  private capabilityExpert(source: CapabilityExpert): LoadedExpert {
    const fingerprint = JSON.stringify([skillFingerprint(source.dir), source.tools, source.servers])
    const key = source.capability + '\0' + source.id + '\0' + source.dir
    const cached = this.loadedExperts.get(key)
    if (cached?.fingerprint === fingerprint) return cached.loaded
    const loaded = loadCapabilityExpert(source)
    this.loadedExperts.set(key, { fingerprint, loaded })
    return loaded
  }

  /** 能力带来的专家 ID（不论此刻是否可用）；它们不走服务端准备 */
  isCapabilityExpert(id: string): boolean {
    return this.experts.some(expert => expert.id === id && expert.capability)
  }

  /** 专家上次编译时记下的技能名称；依赖从目录消失后仍可用于展示 */
  expertSkillName(expertId: string, skillId: string): string | undefined {
    return this.expertVersions.get(expertId)?.skills.find(skill => skill.id === skillId)?.name ?? this.experts.find(expert => expert.id === expertId)?.skills.find(skill => skill.id === skillId)?.name
  }

  expert(id?: string): CompiledExpert | undefined {
    if (!id) return undefined
    const expert = this.experts.find(e => e.id === id)
    if (!expert || !expert.enabled || expert.error) throw new Error('expert_unavailable: ' + id)
    return expert
  }

  /** A new session takes its own copy of defaults, including currently visible resources. */
  capturePreferences(expert?: CompiledExpert): ResourcePreferences {
    const defaults = this.local.resourcePreferences()
    const result = structuredClone(defaults)
    for (const rule of this.rules) if (!rule.required) result.enabled[rule.id] ??= ruleDefault(rule, expert)
    for (const server of this.local.mcpConfig()) {
      result.enabled[serverChoiceId(server.name)] ??= server.enabled ?? true
      result.tool_states[server.name] = { ...server.tool_states, ...result.tool_states[server.name] }
    }
    for (const connector of this.source?.connectors() ?? []) result.enabled[serverChoiceId(connectorName(connector.id))] ??= connectorDefaultEnabled(connector)
    for (const dependency of expert?.definition.connectors ?? []) {
      const key = serverChoiceId(connectorName(dependency.connector_id))
      if (dependency.required) result.enabled[key] = true
      else result.enabled[key] ??= true
    }
    return validateResourcePreferences(result)
  }

  selectedRules(preferences: ResourcePreferences, expert?: CompiledExpert): ConversationRule[] {
    return this.rules.filter(rule => rule.required || (preferences.enabled[rule.id] ?? ruleDefault(rule, expert)))
  }

  ruleReferences(preferences: ResourcePreferences, expert?: CompiledExpert): EngineResourceRef[] {
    const selected = new Set(this.selectedRules(preferences, expert).map(rule => rule.id))
    // Preserve the source order within each group. All sessions share the Markdown originals;
    // the engine reads rules synchronously before accepting a resource update.
    return [...this.rules.filter(r => r.source === 'team'), ...this.rules.filter(r => r.source === 'personal')].map(rule => ({
      id: rule.id, path: ruleFilePath(this.profileDir, rule), version: hash(rule.content), enabled: selected.has(rule.id),
    }))
  }

  unavailableRules(snapshot: ResourceSnapshot, preferences: ResourcePreferences, expert?: CompiledExpert): ConversationRule[] {
    const failed = new Set(this.ruleReferences(preferences, expert).filter(ref => {
      if (!ref.enabled) return false
      const item = snapshot.items.find(item => item.kind === 'rule' && item.id === ref.id)
      return !item?.enabled || !item.available || item.version !== ref.version || item.digest !== ref.version
    }).map(ref => ref.id))
    return this.rules.filter(rule => failed.has(rule.id))
  }

  validateRuleChange(change: ResourcePreferenceChange): void {
    if (change.kind !== 'resource' || !change.id.startsWith('rule/')) return
    const rule = this.rules.find(rule => rule.id === change.id)
    if (!rule) throw new Error('规则不存在或已不可用')
    if (rule.required) throw new Error('必选规则始终生效，不能在会话中修改')
  }

  async resolveConnectors(preferences: ResourcePreferences, expert?: CompiledExpert): Promise<{ connectors: AgentConnector[]; issues: ResourceIssue[]; bindings: Record<string, string> }> {
    const dependencies = expert?.definition.connectors ?? []
    const selected = new Set((this.source?.connectors() ?? []).filter(c => preferences.enabled[serverChoiceId(connectorName(c.id))]).map(c => c.id))
    for (const id of Object.keys(preferences.connector_bindings)) if (preferences.enabled[serverChoiceId(connectorName(id))]) selected.add(id)
    for (const c of dependencies) if (c.required || preferences.enabled[serverChoiceId(connectorName(c.connector_id))]) selected.add(c.connector_id)
    const bindings = Object.fromEntries(Object.entries(preferences.connector_bindings).filter(([id]) => selected.has(id)))
    if (!this.source) return { connectors: [], issues: dependencies.filter(c => c.required).map(c => ({ connector_id: c.connector_id, code: 'missing_connector', blocking: true })), bindings }
    if (!selected.size && !expert?.server) return { connectors: [], issues: [], bindings }
    const result = await this.source.resolve({
      ...(expert?.server ? { expert_id: expert.id } : {}),
      rule_ids: this.selectedRules(preferences, expert).filter(r => r.id.startsWith('rule/server/')).map(r => r.referenceId),
      skill_ids: this.skills.filter(skill => skill.id.startsWith('skill/server/') && preferences.enabled[skill.id]).map(skill => skill.id.slice('skill/server/'.length)),
      connector_ids: [...selected].filter(id => !expert?.server || !dependencies.some(c => c.connector_id === id)),
      connector_bindings: bindings,
    })
    const issues = result.issues.filter(issue => !issue.connector_id || selected.has(issue.connector_id))
    const connectors = result.connectors.filter(c => selected.has(c.id))
    for (const c of connectors) {
      const dependency = dependencies.find(d => d.connector_id === c.id)
      if (dependency) c.tools = (c.tools ?? []).filter(t => (!dependency.tool_allowlist?.length || dependency.tool_allowlist.includes(t.name)) && !dependency.tool_denylist?.includes(t.name))
      if (c.authorization_mode === 'independent') {
        if (!c.credential_id || bindings[c.id] && bindings[c.id] !== c.credential_id) throw new Error('Invalid credential resolution')
        bindings[c.id] = c.credential_id
      }
      if (dependency?.required && !c.tools?.some(t => t.enabled !== false)) issues.push({ connector_id: c.id, code: 'tools_unavailable', blocking: true })
    }
    for (const d of dependencies) if (d.required && !connectors.some(c => c.id === d.connector_id) && !issues.some(i => i.connector_id === d.connector_id && i.blocking)) issues.push({ connector_id: d.connector_id, code: 'missing_connector', blocking: true })
    if (!result.available && !issues.some(i => i.blocking) && result.issues.some(i => !i.connector_id)) issues.push({ code: 'expert_unavailable', blocking: true })
    return { connectors, issues, bindings: { ...preferences.connector_bindings, ...bindings } }
  }

  validateChange(change: ResourcePreferenceChange, expert?: CompiledExpert): void {
    const selectedSkills = change.kind === 'skill_selection' ? change.ids : change.kind === 'resource' && change.enabled ? [change.id] : []
    if (this.source?.ready('skills')) {
      const visible = new Set(this.source.serverSkills().map(skill => serverSkillId(skill.id)))
      if (selectedSkills.some(id => id.startsWith('skill/server/') && !visible.has(id))) throw new Error('所选技能已不可用，请刷新技能列表后重新选择')
    }
    this.validateRuleChange(change)
    if (change.kind === 'resource' && !change.enabled && expert?.definition.connectors.some(c => c.required && serverChoiceId(connectorName(c.connector_id)) === change.id)) throw new Error('专家必需的工具不能关闭')
    if (change.kind === 'connector_credential') {
      const connector = this.source?.connectors().find(c => c.id === change.connectorId)
      if (!connector || connector.authorization_mode !== 'independent' || !connector.credentials?.some(c => c.id === change.credentialId && c.authorization_status === 'authorized' && c.mcp_gateway)) throw new Error('凭证不存在或需要重新认证')
    }
  }

  configuration(revision: number, gatewayKey: string | undefined, expert?: CompiledExpert, preferences?: ResourcePreferences, resolved: AgentConnector[] = []): EngineResourceConfig {
    const prefs = preferences ?? this.local.resourcePreferences()
    const defaultEnabled = preferences === undefined
    const servers: EngineMcpServer[] = this.local.mcpConfig()
    for (const connector of resolved) {
      if (!gatewayKey || !isCallableConnector(connector)) continue
      const names = (connector.tools ?? []).filter(t => t.enabled !== false).map(t => t.name)
      const credential = this.source?.connectors().find(c => c.id === connector.id)?.credentials?.find(c => c.id === connector.credential_id)
      // OMA reuses connections when only tool filters change. A public catalog fingerprint
      // makes reauthorization/schema changes reconnect and discover the current tools.
      const catalogVersion = hash(JSON.stringify([connector.credential_id, credential?.revision, credential?.config_revision, connector.tools_version, connector.tools]))
      servers.push({ name: connectorName(connector.id), transport: 'streamable-http', url: connector.mcp_gateway.url, headers: { Authorization: 'Bearer ' + gatewayKey, 'X-MonkeyAI-Resource-Version': catalogVersion },
        enabled: names.length > 0, tool_filter: { whitelist: names }, connector: { id: connector.id, provider: connector.id } })
    }
    const unique = new Set<string>()
    for (const server of servers) {
      let policyDisabled = resolved.some(c => connectorName(c.id) === server.name && !c.tools?.some(t => t.enabled !== false))
      if (unique.has(server.name)) throw new Error('Duplicate MCP server: ' + server.name)
      unique.add(server.name)
      const provider = expert?.definition.connectors.find(p => p.connector_id === server.connector?.id)
      // Explicit filters would override the Expert default inside OMA; intersect here.
      if (provider) {
        const inherited = { whitelist: provider.tool_allowlist, blacklist: provider.tool_denylist }
        const explicit = server.tool_filter
        const a = inherited.whitelist ?? [], b = explicit?.whitelist ?? []
        const whitelist = a.length && b.length ? a.filter(n => b.includes(n)) : a.length ? a : b
        if (a.length && b.length && !whitelist.length) policyDisabled = true
        server.tool_filter = { whitelist, blacklist: [...new Set([...(inherited.blacklist ?? []), ...(explicit?.blacklist ?? [])])] }
      }
      server.enabled = !policyDisabled && (prefs.enabled[serverChoiceId(server.name)] ?? (defaultEnabled && server.enabled !== false))
      server.tool_states = { ...(defaultEnabled ? server.tool_states : {}), ...prefs.tool_states[server.name] }
    }
    const ref = ({ id, path, version, enabled }: EngineResourceRef, key: string): EngineResourceRef => ({ id, path, version, enabled: enabled && (prefs.enabled[key] ?? defaultEnabled) })
    const requiredSkills = new Set(expert?.definition.skill_ids ?? [])
    return { revision, rules: this.ruleReferences(prefs, expert), skills: this.skills.filter(skill => skill.enabled && !skill.error && prefs.enabled[skill.id] === true && !requiredSkills.has(skill.id)).map(s => ref(s, s.id)),
      experts: [...this.experts.filter(e => e.id !== expert?.id), ...(expert ? [expert] : [])].map(({ id, path, version, enabled }) => ({ id, path, version, enabled })),
      builtin_tools: prefs.builtin_tools, mcp_config: { servers } }
  }

  retain(sessionId: string, config: EngineResourceConfig, expert?: CompiledExpert): void {
    const paths = new Set([...config.skills, ...config.experts].filter(r => r.enabled && this.owned(r.path)).map(r => r.path))
    this.leases.set(sessionId + '/' + config.revision, { paths, config })
    // The engine reads client-owned directories, including pinned earlier generations.
    const retained = this.leases.get(sessionId + '/sources')?.paths ?? new Set<string>()
    for (const path of paths) retained.add(path)
    this.leases.set(sessionId + '/sources', { paths: retained })
    if (!sessionId.startsWith('create-')) {
      const previous = this.sessionSources.get(sessionId) ?? new Set<string>()
      const size = previous.size
      for (const path of retained) previous.add(path)
      if (previous.size !== size) { this.sessionSources.set(sessionId, previous); this.saveSessionSources() }
    }
    if (expert) this.leases.set(sessionId + '/expert', { paths: new Set([expert.path]) })
  }

  settled(sessionId: string, snapshot: ResourceSnapshot): void {
    for (const [key, lease] of this.leases) {
      if (!key.startsWith(sessionId + '/') || !lease.config || lease.config.revision > snapshot.revision) continue
      const pending = snapshot.items.some(i => (i.kind === 'skill' || i.kind === 'expert') && i.status === 'preparing')
      if (!pending) this.leases.delete(key)
    }
    this.collect()
  }

  release(sessionId: string): void {
    for (const key of this.leases.keys()) if (key.startsWith(sessionId + '/')) this.leases.delete(key)
    this.collect()
  }

  discard(sessionId: string, revision: number): void {
    this.leases.delete(sessionId + '/' + revision)
    this.collect()
  }

  forgetSession(sessionId: string): void {
    if (this.sessionSources.delete(sessionId)) this.saveSessionSources()
    this.release(sessionId)
  }

  private saveSessionSources() {
    writeJson(join(this.root, '.session-resource-versions.json'), Object.fromEntries([...this.sessionSources].map(([id, paths]) => [id, [...paths].map(path => relative(this.root, path))])))
  }

  private collect(): void {
    const keep = new Set([...this.current, ...[...this.leases.values()].flatMap(l => [...l.paths]), ...[...this.sessionSources.values()].flatMap(paths => [...paths])])
    if (!this.source || this.source.canPrunePackages()) {
      // A local-only runtime has no remote directory with which to revoke server caches.
      const retired = [...this.known].filter(path => !keep.has(path) && (this.source || /^(?:skills|experts)\/(?:team|user|shared)\/local\/[^/]+\/[a-f0-9]{64}$/.test(relative(this.root, path).split('\\').join('/'))))
      this.source?.forgetPackages(retired.filter(path => this.owned(path)))
      for (const path of retired) {
        if (this.owned(path)) {
          rmSync(path, { recursive: true, force: true })
          if (/^skills\/(?:team|user|shared)\/expert-[a-f0-9]{64}\/[a-f0-9]{64}$/.test(relative(this.root, path).split('\\').join('/'))) {
            try { rmdirSync(dirname(path)) } catch { /* Other retained versions may still use this folder. */ }
          }
        }
        this.known.delete(path)
      }
    }
    // settled / release 每次都会走到这里；账本内容没变就不重写文件
    const entries = [...this.known].map(path => relative(this.root, path))
    const serialized = JSON.stringify(entries)
    if (serialized === this.lastLedger) return
    writeJson(this.ledger, entries)
    this.lastLedger = serialized
  }
  private lastLedger: string | null = null
}
