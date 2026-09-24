import { EventEmitter } from 'node:events'
import { SkillPackages, type PackageSource, type PreparedPackage } from './skill-packages.ts'
import { resourcePresentation } from '@monkeyai/protocol/resource-ownership'
import { resourceFolder, resourceRoot } from '../store/resource-paths.ts'
import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
} from 'node:fs'
import { join, relative } from 'node:path'
import type { AgentConnector, MCPGateway, ResourceCategory, ResourceOwnership, ResourceIssue, ResolveResourcesInput, SkillContent, SkillTags } from '@monkeyai/protocol'
import { AgentApi, ApiError, Catalog } from '../server/api.ts'
import { readJson, writeJson } from '../store/files.ts'

/** UUID 保持完整身份，压缩为短名称，给引擎的 MCP 工具名称留出空间。 */
export function connectorName(id: string): string {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw new Error('Invalid connector ID')
  return 'c' + BigInt('0x' + id.replaceAll('-', '')).toString(36)
}

// 各资源目录独立拉取、只在内存保留正文；技能包仍按内容摘要缓存为文件。
export interface AgentRule extends ResourceOwnership {
  id: string
  name: string
  content: string
  sha256: string
  required: boolean
}
export interface AgentSkill extends ResourceOwnership {
  id: string
  name: string
  description: string
  package_sha256: string
  package_size_bytes?: number
  file_count?: number
  download_path: string
  command_name?: string
  invokable?: boolean
  tags?: { id: string; name: string }[]
}
export interface AgentExpert extends ResourceOwnership {
  id: string
  name: string
  description?: string
  version: string
  manifest_path: string
  available: boolean
  issues: ResourceIssue[]
}
export type { AgentConnector } from '@monkeyai/protocol'
export function isCallableConnector(connector: AgentConnector): connector is AgentConnector & { mcp_gateway: MCPGateway } {
  const gateway = connector.mcp_gateway
  if (
    !gateway ||
    gateway.authentication !== 'api_key' ||
    gateway.transport !== 'streamable_http' ||
    gateway.required_scope !== 'mcp:invoke' ||
    !connector.capabilities?.includes('invoke') ||
    !['authorized', 'not_required'].includes(connector.authorization_status ?? '')
  )
    return false
  try {
    return ['http:', 'https:'].includes(new URL(gateway.url).protocol)
  } catch {
    return false
  }
}
/** 技能包的完整性与下载路径必须严格；不合格的技能只跳过自身 */
function skillProblem(skill: AgentSkill): string | null {
  if (!/^[a-f0-9]{64}$/.test(skill.package_sha256)) return 'package_sha256'
  if (typeof skill.download_path !== 'string' || !skill.download_path.startsWith('/') || skill.download_path.startsWith('//')) return 'download_path'
  return null
}

/** 网关契约里不认识的取值让连接器按不可调用处理（安全侧），这里给出原因便于诊断 */
function unsupportedGateway(connector: AgentConnector): string | null {
  const gateway = connector.mcp_gateway
  if (!gateway) return null
  if (gateway.transport !== 'streamable_http') return `transport ${String(gateway.transport)}`
  if (gateway.authentication !== 'api_key') return `authentication ${String(gateway.authentication)}`
  if (gateway.required_scope !== 'mcp:invoke') return `required_scope ${String(gateway.required_scope)}`
  return null
}

export interface ExpertManifest {
  expert_id: string
  name?: string
  prompt: string
  default_model_id?: string
  version: string
  available: boolean
  rules: AgentRule[]
  skills: AgentSkill[]
  connectors: AgentConnector[]
  issues: ResourceIssue[]
}

/** Credentials are selectable contexts; there is no connection-level fallback for independent auth. */
export function availableCredentials(connector: AgentConnector) {
  return (connector.credentials ?? []).filter(c => c.authorization_status === 'authorized' && Boolean(c.mcp_gateway))
}

export function connectorDefaultEnabled(connector: AgentConnector): boolean {
  return connector.authorization_mode === 'independent' ? availableCredentials(connector).length === 1 : isCallableConnector(connector)
}

export interface ResourceBundle {
  rules?: AgentRule[]
  skills?: AgentSkill[]
  experts?: AgentExpert[]
  connectors?: AgentConnector[]
}

export interface ResourceRow extends ResourceOwnership {
  id: string
  type: 'rule' | 'skill' | 'expert' | 'connector'
  source: 'server' | 'mine'
  name: string
  description: string
  required: boolean
  version: string | null
  updated_at: string
}

export interface ResourceSyncOptions {
  profileDir: string
  userId: string
  api: AgentApi
  log?: (line: string) => void
}

export type ResourceKind = 'rules' | 'skills' | 'experts' | 'connectors'
type Document = ResourceBundle & { version: string; total_count?: number }

/**
 * 规则目录的冷启动缓存。规则正文本来就以明文 Markdown 落在 `rules/` 下，这里不多暴露任何东西，
 * 但它让"规则目录这一刻拉不到"不再等于"这台机器不知道有哪些规则"——后者会让所有会话都发不出消息。
 * 只作为失败时的垫底：每次刷新仍是完整 GET，拉到就覆盖。
 */
const rulesCacheFile = (profileDir: string) => join(resourceRoot(profileDir), 'rules', '.directory.json')

function readRulesCache(profileDir: string): Document | null {
  try {
    const value = readJson<Document>(rulesCacheFile(profileDir))
    return value && typeof value.version === 'string' && Array.isArray(value.rules) && (value.total_count === undefined || value.total_count === value.rules.length) ? value : null
  } catch {
    return null
  }
}

/**
 * 专家私有技能包的归属记录。清单拉不到时运行时不知道某个专家挂着哪些包，
 * 没有这份记录就只能整体停掉回收（一个长期坏掉的清单会让所有历史版本无声堆积）。
 * 只有元信息，没有凭据。
 */
const expertPackagesFile = (profileDir: string) => join(resourceRoot(profileDir), 'experts', '.packages.json')

type ExpertPackage = AgentSkill & { package_dir: string; expert_id: string }

/**
 * 专家清单的跨重启缓存。清单按专家版本不可变，但其中的可用性与连接器问题依赖账号的连接器目录，
 * 所以只在连接器目录与写入时一致时复用；连接器只保留身份与过滤条件，不落任何凭证或网关地址。
 */
const expertManifestsFile = (profileDir: string) => join(resourceRoot(profileDir), 'experts', '.manifests.json')
type ManifestCache = { connectors: string; manifests: Record<string, ExpertManifest> }

function readManifestCache(profileDir: string): ManifestCache {
  try {
    const value = readJson<ManifestCache>(expertManifestsFile(profileDir))
    if (!value || typeof value.connectors !== 'string' || !value.manifests || typeof value.manifests !== 'object') return { connectors: '', manifests: {} }
    const manifests = Object.fromEntries(Object.entries(value.manifests).filter(([id, m]) => m && m.expert_id === id && typeof m.version === 'string' && typeof m.prompt === 'string' && typeof m.available === 'boolean' && Array.isArray(m.skills) && Array.isArray(m.rules) && Array.isArray(m.connectors) && Array.isArray(m.issues)))
    return { connectors: value.connectors, manifests }
  } catch {
    return { connectors: '', manifests: {} }
  }
}

function readExpertPackages(profileDir: string): ExpertPackage[] {
  try {
    const value = readJson<ExpertPackage[]>(expertPackagesFile(profileDir))
    if (!Array.isArray(value)) return []
    return value.filter(item => item && typeof item.expert_id === 'string' && typeof item.package_dir === 'string')
  } catch {
    return []
  }
}

export class ResourceSync extends EventEmitter {
  private readonly o: ResourceSyncOptions
  private readonly catalogs = new Map<ResourceKind, Catalog<Document>>()
  private skills: (ResourceRow & { package_dir: string | null; command_name?: string; invokable?: boolean; tags: { id: string; name: string }[] })[] = []
  private experts: (ResourceRow & { manifest: ExpertManifest | null; available: boolean; prepared: boolean; issues: unknown[] })[] = []
  private expertSkills: ExpertPackage[] = []
  private rules: (ResourceRow & { content: string })[] = []
  private connections: AgentConnector[] = []
  private rulesCache: string | null = null
  private expertPackagesCache: string | null = null
  private manifestCache: ManifestCache
  readonly packages: SkillPackages
  private readonly skillSources = new Map<string, AgentSkill>()
  /** 从目录消失的技能名称，供移除提示和报错展示；只在内存保留 */
  private readonly retiredSkillNames = new Map<string, string>()
  private readonly tagCatalog = new Catalog<SkillTags>()
  private tagRequest?: Promise<SkillTags>
  private readonly preparedSkills = new Map<string, PreparedPackage>()
  private readonly allowedPackages = new Map<string, PackageSource>()
  private readonly refreshing = new Map<ResourceKind, Promise<boolean>>()
  private readonly published = new Set<ResourceKind>()
  private readonly errors = new Map<ResourceKind, string>()
  /** 目录每次轮询都会重新校验，同一条问题只记一次日志 */
  private readonly reported = new Set<string>()
  private readonly expertPreparations = new Map<string, Promise<ExpertManifest>>()
  private stopped = false
  private readonly abort = new AbortController()
  get lastError(): string | null { return [...this.errors.values()].join('; ') || null }
  status() { return Object.fromEntries((['rules', 'skills', 'experts', 'connectors'] as const).map(kind => [kind, { state: this.refreshing.has(kind) ? 'syncing' : this.errors.has(kind) ? 'error' : this.ready(kind) ? 'ok' : 'idle', error: this.errors.get(kind) ?? null }])) }

  constructor(o: ResourceSyncOptions) {
    super()
    this.o = o
    this.packages = new SkillPackages(o.profileDir, o.api, source => {
      const current = this.allowedPackages.get(source.resourceId)
      return !this.stopped && current?.package_sha256 === source.package_sha256 && current.category === source.category && current.storageId === source.storageId && current.expertId === source.expertId
    })
    this.expertSkills = readExpertPackages(o.profileDir)
    this.expertPackagesCache = JSON.stringify(this.expertSkills)
    this.manifestCache = readManifestCache(o.profileDir)
    const cached = readRulesCache(o.profileDir)
    if (cached) {
      const catalog = new Catalog<Document>()
      catalog.seed(cached)
      this.catalogs.set('rules', catalog)
      this.rulesCache = JSON.stringify(cached)
    }
  }
  async resolve(input: ResolveResourcesInput): Promise<ExpertManifest> {
    const result = await this.o.api.request<ExpertManifest>('/api/v1/resources/resolve', 'POST', input)
    if (!result || typeof result.available !== 'boolean' || !Array.isArray(result.connectors) || !Array.isArray(result.issues)) throw new Error('Invalid resource resolution')
    return result
  }
  get userId() { return this.o.userId }

  private row(resource: ResourceOwnership & { id: string; name: string }, type: ResourceRow['type'], version: string, description = ''): ResourceRow {
    return { id: resource.id, name: resource.name, type, source: 'server', ...resourcePresentation(resource, this.o.userId), ownership_type: resource.ownership_type, user: resource.user, shared_users: resource.shared_users, revision: resource.revision, version, description, required: false, updated_at: '' }
  }

  refresh(kinds: ResourceKind[] = ['rules', 'skills', 'experts', 'connectors']): Promise<boolean> {
    if (this.stopped) return Promise.resolve(false)
    return Promise.all(kinds.map(kind => {
      const running = this.refreshing.get(kind)
      if (running) return running
      const task = this.refreshKind(kind).catch(error => {
        this.errors.set(kind, error instanceof Error ? error.message : 'resource_sync_failed')
        if (kind === 'rules') this.published.delete(kind)
        return false
      }).finally(() => { this.refreshing.delete(kind); this.emit('status') })
      this.refreshing.set(kind, task)
      return task
    })).then(changes => changes.some(Boolean))
  }

  async refreshAfterMutation(kinds: ResourceKind[]): Promise<void> {
    await Promise.all(kinds.flatMap(kind => { const task = this.refreshing.get(kind); return task ? [task] : [] }))
    await this.refresh(kinds)
  }

  private async refreshKind(kind: ResourceKind): Promise<boolean> {
    const wasReady = this.ready(kind)
    let catalog = this.catalogs.get(kind)
    if (!catalog) { catalog = new Catalog<Document>(); this.catalogs.set(kind, catalog) }
    try {
      await catalog.refreshList(this.o.api, `/api/v1/${kind}`, kind, value => {
        const doc = value as Document
        if (!doc || typeof doc.version !== 'string' || !Array.isArray(doc[kind])) throw new Error(`Invalid ${kind} directory`)
        // 身份不对无法可靠引用，整份目录不提交；其余问题只跳过这一行，不连累同类的其他资源
        const rows: unknown[] = []
        for (const [index, row] of (doc[kind] as unknown[]).entries()) {
          if (!row || typeof (row as { id?: unknown }).id !== 'string' || !(row as { id: string }).id) throw new Error(`Invalid ${kind} resource #${index + 1}: id`)
          const item = row as { id: string; name?: unknown }
          const problem = typeof item.name !== 'string' ? 'name' : kind === 'skills' ? skillProblem(row as AgentSkill) : null
          if (problem) { this.report(`${kind} ${item.id}`, `资源目录跳过 ${kind} ${item.id}：${problem}`); continue }
          rows.push(kind === 'skills' ? this.normalizeSkill(row as AgentSkill) : row)
        }
        return { ...doc, [kind]: rows }
      }, AbortSignal.any([this.abort.signal, AbortSignal.timeout(20_000)]))
      this.errors.delete(kind)
    } catch (error) {
      this.errors.set(kind, (error as Error).message)
      this.o.log?.((error as Error).message)
      if (kind !== 'rules' || !catalog.value) return false
    }
    if (this.stopped) return false
    const bundle = catalog.value!
    const before = JSON.stringify([this.rules, this.skills, this.experts, this.connections])
    if (kind === 'rules') {
      this.rules = (bundle.rules ?? []).map(r => ({ ...this.row(r, 'rule', r.sha256), required: r.required, content: r.content }))
      const serialized = JSON.stringify(bundle)
      if (serialized !== this.rulesCache) { writeJson(rulesCacheFile(this.o.profileDir), bundle); this.rulesCache = serialized }
    }
    if (kind === 'connectors') {
      const next = (bundle.connectors ?? []).map(c => ({ ...c, ...resourcePresentation(c, this.o.userId) }))
      for (const c of next) {
        const reason = unsupportedGateway(c)
        if (reason) this.report(`connector ${c.id}`, `连接器 ${c.id} 不可调用：${reason}`)
      }
      if (JSON.stringify(next) !== JSON.stringify(this.connections)) for (const expert of this.experts) { expert.manifest = null; expert.prepared = false }
      this.connections = next
    }
    if (kind === 'skills') {
      for (const [id, skill] of this.skillSources) { this.allowedPackages.delete('skill/server/' + id); this.retiredSkillNames.set(id, skill.name) }
      this.skillSources.clear()
      this.skills = (bundle.skills ?? []).map(s => {
        this.skillSources.set(s.id, s)
        const source = this.source(s)
        this.allowedPackages.set(source.resourceId, source)
        const cached = this.packages.cached(source)
        if (cached) this.preparedSkills.set(s.id, cached)
        else this.preparedSkills.delete(s.id)
        return { ...this.row(s, 'skill', s.package_sha256, s.description), package_dir: cached?.path ?? null, command_name: s.command_name ?? cached?.commandName, invokable: s.invokable ?? cached?.invokable, tags: s.tags ?? [] }
      })
      for (const [id, prepared] of this.preparedSkills) if (this.skillSources.get(id)?.package_sha256 !== prepared.version) this.preparedSkills.delete(id)
    }
    if (kind === 'experts') {
      const previous = new Map(this.experts.map(e => [e.id, e]))
      this.experts = (bundle.experts ?? []).map(e => {
        const old = previous.get(e.id), same = old?.version === e.version
        const issues = e.issues ?? []
        const available = e.available || issues.some(issue => issue.blocking) && issues.filter(issue => issue.blocking).every(issue => ['authorization_required', 'credential_selection_required'].includes(issue.code))
        if (!same || !available) for (const key of this.allowedPackages.keys()) if (key.startsWith('expert/' + e.id + '/')) this.allowedPackages.delete(key)
        return { ...this.row(e, 'expert', e.version, e.description), manifest: same ? old.manifest : null, prepared: same && old.prepared || false, available, issues: e.issues ?? [] }
      })
      const ids = new Set(this.experts.map(e => e.id))
      for (const key of this.allowedPackages.keys()) if (key.startsWith('expert/') && !ids.has(key.split('/')[1])) this.allowedPackages.delete(key)
      this.expertSkills = this.expertSkills.filter(s => ids.has(s.expert_id))
      this.saveExpertPackages()
    }
    this.packages.invalidate()
    this.published.add(kind)
    if (kind === 'experts' || kind === 'connectors') this.restoreManifests()
    const changed = !wasReady || before !== JSON.stringify([this.rules, this.skills, this.experts, this.connections])
    // Each directory publishes immediately; a slow unrelated directory never gates rules.
    if (changed) this.emit('changed', kind)
    return changed
  }

  private source(skill: AgentSkill, expertId?: string): PackageSource {
    const expert = expertId ? this.experts.find(e => e.id === expertId) : undefined
    const category = resourcePresentation(expert ?? skill, this.o.userId).scope
    return { ...skill, category, storageId: expertId ? 'expert-' + createHash('sha256').update(expertId + '/' + skill.id).digest('hex') : skill.id, expertId, resourceId: expertId ? 'expert/' + expertId + '/' + skill.id : 'skill/server/' + skill.id }
  }

  private expertSkillSource(skill: AgentSkill, expertId: string): PackageSource {
    const visible = this.skillSources.get(skill.id)
    return visible?.package_sha256 === skill.package_sha256 ? this.source(visible) : this.source(skill, expertId)
  }

  async ensureSkill(id: string, signal?: AbortSignal, priority = 1): Promise<void> {
    signal?.throwIfAborted()
    if (this.skillPrepared(id)) return
    if (!this.ready('skills') || !this.skillSources.has(id)) await this.refresh(['skills'])
    signal?.throwIfAborted()
    const skill = this.skillSources.get(id)
    if (!skill) throw new Error('skill_not_found: ' + id)
    try {
      await this.prepareSkill(skill, signal, priority)
    } catch (error) {
      signal?.throwIfAborted()
      if (this.stopped) throw error
      const temporary = error instanceof ApiError && (error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500 && error.status < 600)
      const stale = error instanceof ApiError && [404, 409, 410].includes(error.status) || error instanceof Error && ['skill_unavailable', 'skill_version_changed', 'skill_checksum_mismatch'].includes(error.message)
      if (!temporary && !stale) throw error
      // Historical choices can outlive the in-memory catalog. Revalidate once;
      // only retry this selected package, without changing any saved choices.
      await this.refresh(['skills'])
      signal?.throwIfAborted()
      const current = this.skillSources.get(id)
      if (!current || this.stopped) throw error
      const changed = current.package_sha256 !== skill.package_sha256 || current.download_path !== skill.download_path || resourcePresentation(current, this.o.userId).scope !== resourcePresentation(skill, this.o.userId).scope
      if (!temporary && !changed) throw error
      await this.prepareSkill(current, signal, priority)
    }
  }

  async retrySkill(id: string): Promise<void> {
    const skill = this.skillSources.get(id)
    if (skill) { this.packages.forget(this.source(skill)); this.preparedSkills.delete(id) }
    await this.ensureSkill(id)
  }

  private async prepareSkill(skill: AgentSkill, signal?: AbortSignal, priority = 1): Promise<void> {
    const source = this.source(skill)
    const prepared = await this.packages.ensure(source, signal, priority)
    const row = this.skills.find(s => s.id === skill.id && s.version === prepared.version)
    if (!row) throw new Error('skill_version_changed')
    row.package_dir = prepared.path
    row.command_name = prepared.commandName
    row.invokable = prepared.invokable
    this.preparedSkills.set(skill.id, prepared)
  }

  skillPrepared(id: string, expected?: Pick<PreparedPackage, 'path' | 'version'>): boolean {
    const skill = this.skillSources.get(id)
    const prepared = this.preparedSkills.get(id)
    if (!skill || !prepared || prepared.version !== skill.package_sha256 || expected && (expected.version !== prepared.version || expected.path !== prepared.path)) return false
    const source = this.source(skill)
    return prepared.path === this.packages.cached(source)?.path && this.packages.ready(source)
  }

  /** Match the current expert descriptor to its published dependency indexes without disk probes. */
  expertPrepared(id: string): boolean {
    const expert = this.experts.find(item => item.id === id)
    if (this.stopped || !expert?.available || !expert.prepared || !expert.manifest) return false
    const prepared = new Map(this.expertSkills.filter(skill => skill.expert_id === id).map(skill => [skill.id, skill]))
    return expert.manifest.skills.every(skill => {
      const source = this.expertSkillSource(skill, id), dependency = prepared.get(skill.id)
      return dependency?.package_sha256 === skill.package_sha256 && dependency.package_dir === this.packages.cached(source)?.path && this.packages.ready(source)
    })
  }

  private connectorsKey(): string {
    return createHash('sha256').update(JSON.stringify(this.connections)).digest('hex')
  }

  /** 重启后按版本复用已缓存的清单；连接器目录变过就重新拉取。 */
  private restoreManifests() {
    if (!this.ready('experts') || !this.ready('connectors') || this.manifestCache.connectors !== this.connectorsKey()) return
    for (const expert of this.experts) {
      const manifest = this.manifestCache.manifests[expert.id]
      if (!expert.manifest && expert.available && manifest?.version === expert.version) expert.manifest = manifest
    }
  }

  private rememberManifest(manifest: ExpertManifest) {
    if (!this.ready('connectors') || !this.ready('experts')) return
    const connectors = this.connectorsKey()
    const ids = new Set(this.experts.map(expert => expert.id))
    const manifests = this.manifestCache.connectors === connectors ? Object.fromEntries(Object.entries(this.manifestCache.manifests).filter(([id]) => ids.has(id))) : {}
    manifests[manifest.expert_id] = { ...manifest, connectors: manifest.connectors.map(({ id, name, required, tool_allowlist, tool_denylist }) => ({ id, name, required, tool_allowlist, tool_denylist }) as AgentConnector) }
    this.manifestCache = { connectors, manifests }
    try { writeJson(expertManifestsFile(this.o.profileDir), this.manifestCache) }
    catch (error) { this.o.log?.('expert manifest cache write failed: ' + String(error)) }
  }

  async ensureExpert(id: string, signal?: AbortSignal): Promise<void> {
    if (!this.ready('experts')) await this.refresh(['experts'])
    signal?.throwIfAborted()
    // 同一次新建会多次确认专家；清单与依赖都已就绪时不再逐个排队包任务。
    if (this.expertPrepared(id)) return
    const row = this.experts.find(e => e.id === id)
    if (!row || !row.available) throw new Error('expert_unavailable: ' + id)
    const version = row.version!, key = id + '/' + version
    const current = () => this.experts.find(e => e.id === id && e.version === version && e.available)
    let manifest = row.manifest
    if (!manifest) {
      let loading = this.expertPreparations.get(key)
      if (!loading) {
        const descriptor = this.catalogs.get('experts')?.value?.experts?.find(e => e.id === id)
        if (!descriptor) throw new Error('expert_unavailable')
        loading = this.o.api.fetch(descriptor.manifest_path, { signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(20_000)]) }).then(response => response.json() as Promise<ExpertManifest>).then(value => {
          if (!value || value.expert_id !== id || value.version !== version || typeof value.prompt !== 'string' || !Array.isArray(value.skills)) throw new Error('Invalid expert manifest')
          if (typeof value.available === 'boolean' && Array.isArray(value.rules) && Array.isArray(value.connectors) && Array.isArray(value.issues)) this.rememberManifest(value)
          return value
        }).finally(() => this.expertPreparations.delete(key))
        this.expertPreparations.set(key, loading)
      }
      manifest = await new Promise<ExpertManifest>((resolve, reject) => {
        const abort = () => reject(signal?.reason)
        signal?.addEventListener('abort', abort, { once: true })
        void loading!.then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort))
      })
    }
    signal?.throwIfAborted()
    if (this.stopped || !current()) throw new Error('expert_unavailable')
    current()!.manifest = manifest
    const group = new AbortController()
    const preparationSignal = signal ? AbortSignal.any([signal, group.signal]) : group.signal
    const results = await Promise.allSettled(manifest.skills.map(async skill => {
      const source = this.expertSkillSource(skill, id)
      this.allowedPackages.set(source.resourceId, source)
      try {
        const prepared = await this.packages.ensure(source, preparationSignal, 2)
        return { ...skill, expert_id: id, package_dir: prepared.path }
      } catch (error) { group.abort(error); throw error }
    }))
    const packages = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    if (!this.stopped) {
      // Remember completed dependencies even if a sibling failed; retries reuse
      // them and catalog removal can still collect these partial preparations.
      for (const pkg of packages) if (!this.expertSkills.some(old => old.expert_id === id && old.id === pkg.id && old.package_sha256 === pkg.package_sha256 && old.package_dir === pkg.package_dir)) this.expertSkills.push(pkg)
      this.saveExpertPackages()
    }
    signal?.throwIfAborted()
    if (this.stopped || !current()) throw new Error('expert_unavailable')
    const failure = results.find(result => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
    this.expertSkills = [...this.expertSkills.filter(s => s.expert_id !== id), ...packages]
    current()!.prepared = true
    this.saveExpertPackages()
  }

  skillStates(ids?: string[]) {
    const selected = ids ? new Set(ids) : undefined
    return [...this.skillSources.values()].filter(s => !selected || selected.has('skill/server/' + s.id)).map(s => this.packages.state(this.source(s)))
  }

  private saveExpertPackages() {
    const serialized = JSON.stringify(this.expertSkills)
    if (serialized === this.expertPackagesCache) return
    writeJson(expertPackagesFile(this.o.profileDir), this.expertSkills)
    this.expertPackagesCache = serialized
  }

  stop() { this.stopped = true; this.abort.abort(); this.packages.stop() }

  serverRules() {
    return this.rules
  }
  rulesReady(): boolean {
    return this.ready('rules')
  }
  ready(kind: ResourceKind): boolean { return this.published.has(kind) }
  /** 最近一次技能目录同步成功：此时目录里没有的技能可以确认已被删除或不再可见 */
  skillsConfirmed(): boolean { return this.published.has('skills') && !this.errors.has('skills') }
  skillListed(id: string): boolean { return this.skillSources.has(id) }
  /** 当前目录名称，其次是消失前的目录名称，最后是本机包索引里的命令名 */
  skillName(id: string): string | null { return this.skillSources.get(id)?.name ?? this.retiredSkillNames.get(id) ?? this.packages.commandNameOf(id) ?? null }
  serverSkills() {
    return this.skills
  }
  private report(key: string, line: string): void {
    if (this.reported.has(key + line)) return
    this.reported.add(key + line)
    this.o.log?.(line)
  }
  /** 说明缺省为空；格式不对的标签只丢自身 */
  private normalizeSkill(skill: AgentSkill): AgentSkill {
    const tags = Array.isArray(skill.tags) ? skill.tags.filter(tag => tag && typeof tag.id === 'string' && typeof tag.name === 'string') : []
    if (skill.tags !== undefined && tags.length !== (Array.isArray(skill.tags) ? skill.tags.length : -1)) this.report(`skill tags ${skill.id}`, `技能 ${skill.id} 的部分标签格式无效，已忽略`)
    return { ...skill, description: typeof skill.description === 'string' ? skill.description : '', ...(skill.tags === undefined ? {} : { tags }) }
  }
  skillTags(): Promise<SkillTags> {
    if (this.stopped) return Promise.reject(new Error('skill_tags_unavailable'))
    if (this.tagRequest) return this.tagRequest
    const task = this.tagCatalog.refresh(this.o.api, '/api/v1/skills/tags', value => {
      const result = value as SkillTags
      if (!result || typeof result.version !== 'string' || !Array.isArray(result.tags)) throw new Error('Invalid skill tags')
      // 单个标签有问题只丢这一个，筛选和编辑照常可用
      const ids = new Set<string>()
      const tags = result.tags.filter(tag => {
        const valid = tag && typeof tag.id === 'string' && tag.id && typeof tag.name === 'string' && tag.name.trim() && !ids.has(tag.id)
        if (!valid) this.report(`tag ${JSON.stringify(tag?.id)}`, `技能标签跳过 ${JSON.stringify(tag?.id)}：id 或名称无效，或 id 重复`)
        else ids.add(tag.id)
        return valid
      })
      return { ...result, tags }
    }, AbortSignal.any([this.abort.signal, AbortSignal.timeout(20_000)]))
      .then(() => this.tagCatalog.value!)
      .finally(() => { if (this.tagRequest === task) this.tagRequest = undefined })
    this.tagRequest = task
    return task
  }
  /** 详情是显式需求：按可见 ID 准备当前包并读取正文，不改变会话或默认选择。 */
  async skillContent(id: string): Promise<SkillContent> {
    let skill = this.skills.find((item) => item.id === id)
    if (!skill) throw new Error('skill_not_found')
    if (!skill.package_dir || !existsSync(join(skill.package_dir, 'SKILL.md'))) {
      const version = skill.version
      try {
        if (skill.package_dir) this.packages.forget(this.source(this.skillSources.get(id)!))
        await this.ensureSkill(id, this.abort.signal, 2)
      } catch (error) {
        this.o.log?.(String(error))
        if ((error as Error).message === 'skill_content_too_large') throw error
        throw new Error('skill_content_unavailable')
      }
      // A refresh may have replaced the catalog row while the package was loading.
      skill = this.skills.find(item => item.id === id && item.version === version)
    }
    if (!skill?.package_dir || !skill.version) throw new Error('skill_content_unavailable')
    const path = join(skill.package_dir, 'SKILL.md')
    let file: number | undefined
    try {
      const root = resourceRoot(this.o.profileDir)
      const folder = relative(root, resourceFolder(this.o.profileDir, 'skills', skill.scope!, skill.id))
      if (realpathSync(path) !== join(realpathSync(root), folder, skill.version, 'SKILL.md')) throw new Error('skill_content_unavailable')
      file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const stat = fstatSync(file)
      if (!stat.isFile()) throw new Error('skill_content_unavailable')
      const limit = 512 * 1024
      if (stat.size > limit) throw new Error('skill_content_too_large')
      const buffer = Buffer.alloc(limit + 1)
      let length = 0
      while (length < buffer.length) {
        const count = readSync(file, buffer, length, buffer.length - length, length)
        if (!count) break
        length += count
      }
      if (length > limit) throw new Error('skill_content_too_large')
      const markdown = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length))
      return { content: markdown.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/, '').trim() }
    } catch (error) {
      if ((error as Error).message === 'skill_content_too_large') throw error
      throw new Error('skill_content_unavailable')
    } finally {
      if (file !== undefined) closeSync(file)
    }
  }
  serverExperts() {
    return this.experts
  }
  connectors() {
    return this.connections
  }

  expertSkillPackages() {
    return this.expertSkills
  }

  /** Downloaded versions referenced by the current catalog; runtime owns lifetime. */
  packagePaths(): string[] {
    return [...this.skillSources.values()].map(s => join(resourceFolder(this.o.profileDir, 'skills', resourcePresentation(s, this.o.userId).scope, s.id), s.package_sha256)).concat(this.expertSkills.map(s => s.package_dir))
  }
  retiredPackagePaths(): string[] { return this.packages.retiredPaths() }
  forgetPackages(paths: readonly string[]): void {
    if (!paths.length) return
    this.packages.forgetPaths(paths)
    const retired = new Set(paths)
    for (const [id, prepared] of this.preparedSkills) if (retired.has(prepared.path)) this.preparedSkills.delete(id)
  }
  /**
   * 两个目录都拉到了就可以回收：此时 packagePaths() 已经涵盖当前在用的全部包。
   * 清单缺失的专家不再让整体回收停摆——它上一轮的包由 packagePaths() 继续保护，
   * 否则任何一个长期拉不到的专家清单都会让所有历史版本目录无声堆积。
   */
  canPrunePackages(): boolean {
    return this.ready('skills') && this.ready('experts')
  }
}
