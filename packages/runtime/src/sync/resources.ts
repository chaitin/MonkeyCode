import { resourcePresentation } from '@monkeyai/protocol/resource-ownership'
import { resourceFolder, resourceRoot } from '../store/resource-paths.ts'
import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { AgentConnector, MCPGateway, ResourceCategory, ResourceOwnership, ResourceIssue, ResolveResourcesInput, SkillContent } from '@monkeyai/protocol'
import { AgentApi, Catalog } from '../server/api.ts'
import { readJson, writeJson } from '../store/files.ts'
import { readZip } from '../store/zip.ts'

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

type ResourceKind = 'rules' | 'skills' | 'experts' | 'connectors'
type Document = ResourceBundle & { version: string }

/**
 * 规则目录的冷启动缓存。规则正文本来就以明文 Markdown 落在 `rules/` 下，这里不多暴露任何东西，
 * 但它让"规则目录这一刻拉不到"不再等于"这台机器不知道有哪些规则"——后者会让所有会话都发不出消息。
 * 只作为失败时的垫底：每次刷新仍是完整 GET，拉到就覆盖。
 */
const rulesCacheFile = (profileDir: string) => join(resourceRoot(profileDir), 'rules', '.directory.json')

function readRulesCache(profileDir: string): Document | null {
  try {
    const value = readJson<Document>(rulesCacheFile(profileDir))
    return value && typeof value.version === 'string' && Array.isArray(value.rules) ? value : null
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

function readExpertPackages(profileDir: string): ExpertPackage[] {
  try {
    const value = readJson<ExpertPackage[]>(expertPackagesFile(profileDir))
    if (!Array.isArray(value)) return []
    // 上一轮就已经被回收掉的目录不再登记，免得把不存在的路径一直带进账本
    return value.filter(item => item && typeof item.expert_id === 'string' && typeof item.package_dir === 'string' && existsSync(item.package_dir))
  } catch {
    return []
  }
}

export class ResourceSync {
  private readonly o: ResourceSyncOptions
  private readonly catalogs = new Map<ResourceKind, Catalog<Document>>()
  private skills: (ResourceRow & { package_dir: string | null; tags: { id: string; name: string }[] })[] = []
  private experts: (ResourceRow & { manifest: ExpertManifest | null; available: boolean; issues: unknown[] })[] = []
  private expertSkills: ExpertPackage[] = []
  private rules: (ResourceRow & { content: string })[] = []
  private connections: AgentConnector[] = []
  private rulesCache: string | null = null
  private expertPackagesCache: string | null = null
  lastError: string | null = null

  constructor(o: ResourceSyncOptions) {
    this.o = o
    this.expertSkills = readExpertPackages(o.profileDir)
    this.expertPackagesCache = JSON.stringify(this.expertSkills)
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

  async refresh(): Promise<boolean> {
    const complete = this.canPrunePackages()
    const before = JSON.stringify([this.rules, this.skills, this.experts, this.connections])
    const errors: string[] = []
    const kinds: ResourceKind[] = ['rules', 'skills', 'experts', 'connectors']
    const results = await Promise.allSettled(
      kinds.map(async (kind) => {
        let catalog = this.catalogs.get(kind)
        if (!catalog) {
          catalog = new Catalog<Document>()
          this.catalogs.set(kind, catalog)
        }
        try {
          await catalog.refresh(this.o.api, `/api/v1/${kind}`, (value) => {
            const doc = value as Document
            if (!doc || typeof doc.version !== 'string' || !Array.isArray(doc[kind])) throw new Error(`Invalid ${kind} directory`)
            return doc
          })
        } catch (error) {
          // 规则目录拉不到时退回上一次的正文：宁可用旧规则，也不能让运行时"以为这台机器没有规则"，
          // 那会让所有会话在 rulesReady() 上被拦住，或者更糟——带着空规则跑起来。
          if (kind !== 'rules' || !catalog.value) throw error
          errors.push((error as Error).message)
        }
        return { kind, bundle: catalog.value! }
      }),
    )
    const connectorResult = results.find(result => result.status === 'fulfilled' && result.value.kind === 'connectors')
    const connectorsChanged = connectorResult?.status === 'fulfilled' && JSON.stringify((connectorResult.value.bundle.connectors ?? []).map(c => ({ ...c, ...resourcePresentation(c, this.o.userId) }))) !== JSON.stringify(this.connections)
    for (const result of results) {
      if (result.status === 'rejected') {
        errors.push((result.reason as Error).message)
        continue
      }
      const { kind, bundle } = result.value
      const row = (resource: ResourceOwnership & { id: string; name: string }, type: ResourceRow['type'], version: string, description = ''): ResourceRow => ({
        id: resource.id,
        name: resource.name,
        type,
        source: 'server',
        ...resourcePresentation(resource, this.o.userId),
        ownership_type: resource.ownership_type,
        user: resource.user,
        shared_users: resource.shared_users,
        revision: resource.revision,
        version,
        description,
        required: false,
        updated_at: '',
      })
      if (kind === 'rules') {
        this.rules = (bundle.rules ?? []).map((r) => ({ ...row(r, 'rule', r.sha256), required: r.required, content: r.content }))
        const serialized = JSON.stringify(bundle)
        if (serialized !== this.rulesCache) {
          try {
            writeJson(rulesCacheFile(this.o.profileDir), bundle)
            this.rulesCache = serialized
          } catch (error) {
            errors.push(`规则目录缓存：${(error as Error).message}`)
          }
        }
      }
      if (kind === 'connectors') this.connections = (bundle.connectors ?? []).map(c => ({ ...c, ...resourcePresentation(c, this.o.userId) }))
      // 即使目录 304 也检查文件和清单，下载失败可在下次刷新恢复。
      if (kind === 'skills') {
        const next: typeof this.skills = []
        for (const s of bundle.skills ?? []) {
          let dir: string | null = null
          try {
            dir = await this.downloadSkill(s)
          } catch (error) {
            errors.push(`Skill ${s.name}: ${(error as Error).message}`)
          }
          next.push({ ...row(s, 'skill', s.package_sha256, s.description), package_dir: dir, tags: s.tags ?? [] })
        }
        this.skills = next
      }
      if (kind === 'experts') {
        const next: typeof this.experts = []
        const packages: typeof this.expertSkills = []
        for (const e of bundle.experts ?? []) {
          let manifest = connectorsChanged ? null : this.experts.find((prev) => prev.id === e.id && prev.manifest?.version === e.version)?.manifest ?? null
          if (!manifest) {
            try {
              const candidate = await this.o.api.request<ExpertManifest>(e.manifest_path)
              if (!candidate || candidate.expert_id !== e.id || candidate.version !== e.version || typeof candidate.prompt !== 'string') throw new Error('Invalid expert manifest')
              manifest = candidate
            } catch (error) {
              errors.push(`Expert ${e.name}: ${(error as Error).message}`)
            }
          }
          // 清单这轮没拉到：把上一轮已下载的技能包原样登记，免得被回收后又要重新下载。
          // 这些包仍然算"在用"，但专家自己保持不可用（manifest 为空 → canConfigure 为假）。
          if (!manifest) packages.push(...this.expertSkills.filter(s => s.expert_id === e.id))
          let skillsReady = true
          for (const skill of manifest?.skills ?? []) {
            try {
              const visible = this.skills.find(s => s.id === skill.id)
              const scope = visible ? { category: visible.scope!, id: skill.id } : { category: resourcePresentation(e, this.o.userId).scope, id: 'expert-' + createHash('sha256').update(e.id + '/' + skill.id).digest('hex') }
              packages.push({ ...skill, expert_id: e.id, package_dir: await this.downloadSkill(skill, scope) })
            } catch (error) {
              skillsReady = false
              errors.push(`Expert ${e.name}, skill ${skill.name}: ${(error as Error).message}`)
            }
          }
          // Credential problems can be addressed after selecting the expert in a new conversation.
          const credentialIssues = (manifest?.issues ?? []).filter(issue => issue.blocking)
          const canConfigure = Boolean(manifest) && (e.available && manifest!.available || credentialIssues.length > 0 && credentialIssues.every(issue => ['authorization_required', 'credential_selection_required'].includes(issue.code)))
          next.push({ ...row(e, 'expert', e.version, e.description), manifest, available: canConfigure && skillsReady, issues: e.issues ?? [] })
        }
        this.experts = next
        this.expertSkills = packages
        const serialized = JSON.stringify(packages)
        if (serialized !== this.expertPackagesCache) {
          try {
            writeJson(expertPackagesFile(this.o.profileDir), packages)
            this.expertPackagesCache = serialized
          } catch (error) {
            errors.push(`专家技能包归属：${(error as Error).message}`)
          }
        }
      }
    }
    this.lastError = errors.join('; ') || null
    if (this.lastError) this.o.log?.(this.lastError)
    return before !== JSON.stringify([this.rules, this.skills, this.experts, this.connections]) || (!complete && this.canPrunePackages())
  }

  serverRules() {
    return this.rules
  }
  rulesReady(): boolean {
    return Boolean(this.catalogs.get('rules')?.value)
  }
  ready(kind: ResourceKind): boolean { return Boolean(this.catalogs.get(kind)?.value) }
  serverSkills() {
    return this.skills
  }
  /** 按当前可见目录中的 ID 读取已校验的包，不能读取其他资源或客户端提供的路径。 */
  skillContent(id: string): SkillContent {
    const skill = this.skills.find((item) => item.id === id)
    if (!skill) throw new Error('skill_not_found')
    if (!skill.package_dir || !skill.version) throw new Error('skill_content_unavailable')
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

  /** 下载技能包，校验 sha256，解到 skills/<归属>/<id>/<sha256>/，返回目录 */
  private async downloadSkill(s: AgentSkill, scope = { category: resourcePresentation(s, this.o.userId).scope, id: s.id }): Promise<string> {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(s.id) || !/^[a-f0-9]{64}$/.test(s.package_sha256)) throw new Error('Invalid skill package identity')
    const target = join(resourceFolder(this.o.profileDir, 'skills', scope.category, scope.id), s.package_sha256)
    if (existsSync(join(target, 'SKILL.md'))) return target
    const r = await this.o.api.fetch(s.download_path, { signal: AbortSignal.timeout(60_000) })
    if (!r.ok) throw new Error(`download ${r.status}`)
    const reader = r.body?.getReader()
    if (!reader) throw new Error('Empty skill package')
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        size += chunk.value.length
        if (size > 20 * 1024 * 1024) {
          await reader.cancel().catch(() => {})
          throw new Error('Skill ZIP exceeds 20 MiB')
        }
        chunks.push(chunk.value)
      }
    } finally {
      reader.releaseLock()
    }
    const buf = Buffer.concat(chunks)
    const sha = createHash('sha256').update(buf).digest('hex')
    if (sha !== s.package_sha256) throw new Error(`sha256 mismatch (${sha.slice(0, 8)} != ${s.package_sha256.slice(0, 8)})`)
    const entries = readZip(buf, { maxFiles: 500, maxBytes: 50 * 1024 * 1024 })
    const manifest = entries.find((e) => e.name === 'SKILL.md' || e.name.endsWith('/SKILL.md'))
    if (!manifest) throw new Error('package has no SKILL.md')
    const root = manifest.name.slice(0, manifest.name.length - 'SKILL.md'.length)
    const tmp = `${target}.tmp-${process.pid}`
    rmSync(tmp, { recursive: true, force: true })
    for (const e of entries) {
      if (!e.name.startsWith(root)) continue
      const rel = e.name.slice(root.length)
      if (!rel || rel.includes('..') || rel.startsWith('/') || rel.includes('\\')) continue
      const out = join(tmp, rel)
      mkdirSync(dirname(out), { recursive: true })
      writeFileSync(out, e.data)
    }
    rmSync(target, { recursive: true, force: true })
    mkdirSync(dirname(target), { recursive: true })
    renameSync(tmp, target)
    this.o.log?.(`skill ${s.name} ${s.package_sha256.slice(0, 8)} downloaded`)
    return target
  }

  expertSkillPackages() {
    return this.expertSkills
  }

  /** Downloaded versions referenced by the current catalog; runtime owns lifetime. */
  packagePaths(): string[] {
    return [...this.skills.flatMap(s => s.package_dir ? [s.package_dir] : []), ...this.expertSkills.map(s => s.package_dir)]
  }
  /**
   * 两个目录都拉到了就可以回收：此时 packagePaths() 已经涵盖当前在用的全部包。
   * 清单缺失的专家不再让整体回收停摆——它上一轮的包由 packagePaths() 继续保护，
   * 否则任何一个长期拉不到的专家清单都会让所有历史版本目录无声堆积。
   */
  canPrunePackages(): boolean {
    return Boolean(this.catalogs.get('skills')?.value && this.catalogs.get('experts')?.value)
  }
}
