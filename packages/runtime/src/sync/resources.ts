import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  cpSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import type { MCPGateway, ResourceOwnership, SkillContent } from '@monkeyai/protocol'
import { AgentApi, Catalog } from '../server/api.ts'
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
  issues: unknown[]
}
export interface AgentConnector extends ResourceOwnership {
  id: string
  provider_id: string
  provider_identifier?: string
  name: string
  authorization_mode?: string
  authorization_method?: string | null
  authorization_status: string
  connection_status?: string
  capabilities?: string[]
  mcp_gateway?: MCPGateway
  tools: { id?: string; name: string; description?: string }[]
  tools_version?: string
}
export function isCallableConnector(connector: AgentConnector): connector is AgentConnector & { mcp_gateway: MCPGateway } {
  const gateway = connector.mcp_gateway
  if (
    !gateway ||
    gateway.authentication !== 'api_key' ||
    gateway.transport !== 'streamable_http' ||
    gateway.required_scope !== 'mcp:invoke' ||
    !connector.capabilities?.includes('invoke') ||
    !['authorized', 'not_required'].includes(connector.authorization_status)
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
  providers: { provider_id: string; required?: boolean; tool_allowlist?: string[]; tool_denylist?: string[]; connectors?: AgentConnector[] }[]
  connectors?: AgentConnector[]
  issues: unknown[]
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
  api: AgentApi
  log?: (line: string) => void
}

type ResourceKind = 'rules' | 'skills' | 'experts' | 'connectors'
type Document = ResourceBundle & { version: string }

export class ResourceSync {
  private readonly o: ResourceSyncOptions
  private readonly catalogs = new Map<ResourceKind, Catalog<Document>>()
  private skills: (ResourceRow & { package_dir: string | null; tags: { id: string; name: string }[] })[] = []
  private experts: (ResourceRow & { manifest: ExpertManifest | null; available: boolean; issues: unknown[] })[] = []
  private expertSkills: (AgentSkill & { package_dir: string })[] = []
  private rules: (ResourceRow & { content: string })[] = []
  private connections: AgentConnector[] = []
  /** null 表示引用清单尚未确认；空集合才表示确实没有需要保留的包。 */
  private packageReferences: Set<string> | null = null
  lastError: string | null = null

  constructor(o: ResourceSyncOptions) {
    this.o = o
  }
  private get packagesDir() {
    return join(this.o.profileDir, 'packages')
  }

  async refresh(): Promise<boolean> {
    const hadPackageReferences = this.packageReferences !== null
    this.packageReferences = null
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
        await catalog.refresh(this.o.api, `/api/v1/${kind}`, (value) => {
          const doc = value as Document
          if (!doc || typeof doc.version !== 'string' || !Array.isArray(doc[kind])) throw new Error(`Invalid ${kind} directory`)
          return doc
        })
        return { kind, bundle: catalog.value! }
      }),
    )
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
        ownership_type: resource.ownership_type,
        owner_user_id: resource.owner_user_id,
        owner_name: resource.owner_name,
        creator: resource.creator,
        shared_users: resource.shared_users,
        revision: resource.revision,
        version,
        description,
        required: false,
        updated_at: '',
      })
      if (kind === 'rules') this.rules = (bundle.rules ?? []).map((r) => ({ ...row(r, 'rule', r.sha256), required: r.required, content: r.content }))
      if (kind === 'connectors') this.connections = bundle.connectors ?? []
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
          let manifest = this.experts.find((prev) => prev.id === e.id && prev.manifest?.version === e.version)?.manifest ?? null
          if (!manifest) {
            try {
              const candidate = await this.o.api.request<ExpertManifest>(e.manifest_path)
              if (!candidate || candidate.expert_id !== e.id || candidate.version !== e.version || typeof candidate.prompt !== 'string') throw new Error('Invalid expert manifest')
              manifest = candidate
            } catch (error) {
              errors.push(`Expert ${e.name}: ${(error as Error).message}`)
            }
          }
          let skillsReady = true
          for (const skill of manifest?.skills ?? []) {
            try {
              packages.push({ ...skill, package_dir: await this.downloadSkill(skill) })
            } catch (error) {
              skillsReady = false
              errors.push(`Expert ${e.name}, skill ${skill.name}: ${(error as Error).message}`)
            }
          }
          next.push({ ...row(e, 'expert', e.version, e.description), manifest, available: e.available && Boolean(manifest?.available) && skillsReady, issues: e.issues ?? [] })
        }
        this.experts = next
        this.expertSkills = packages
      }
    }
    if (this.catalogs.get('skills')?.value && this.catalogs.get('experts')?.value && this.experts.every((expert) => expert.manifest)) {
      this.packageReferences = new Set([
        ...this.skills.map((skill) => `${skill.id}/${skill.version}`),
        ...this.experts.flatMap((expert) => (expert.manifest?.skills ?? []).map((skill) => `${skill.id}/${skill.package_sha256}`)),
      ])
    }
    this.lastError = errors.join('; ') || null
    if (this.lastError) this.o.log?.(this.lastError)
    return before !== JSON.stringify([this.rules, this.skills, this.experts, this.connections]) || (!hadPackageReferences && this.packageReferences !== null)
  }

  serverRules() {
    return this.rules
  }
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
      if (realpathSync(path) !== join(realpathSync(this.packagesDir), skill.id, skill.version, 'SKILL.md')) throw new Error('skill_content_unavailable')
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

  /** 下载技能包，校验 sha256，解到 packages/<id>/<sha256>/，返回目录 */
  private async downloadSkill(s: AgentSkill): Promise<string> {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(s.id) || !/^[a-f0-9]{64}$/.test(s.package_sha256)) throw new Error('Invalid skill package identity')
    const target = join(this.packagesDir, s.id, s.package_sha256)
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

  // ---------- 物化 ----------

  /**
   * 把服务端资源写到引擎目录。myRules 是"我的规则"正文，追加在服务端规则之后；
   * modelId 把专家的 default_model_id 换成引擎认的ID；mySkillsDir 里已有的"我的技能"保留。
   */
  materialize(engineDir: string, myRules: string, modelId: (id: string) => string | undefined): void {
    mkdirSync(engineDir, { recursive: true })
    // 规则
    const parts: string[] = []
    for (const r of this.serverRules()) parts.push(`<!-- ${r.required ? 'required' : 'team'} rule: ${r.name} (${r.id}) -->\n${r.content.trim()}`)
    if (myRules.trim()) parts.push(`<!-- my rules -->\n${myRules.trim()}`)
    const agentsMd = join(engineDir, 'AGENTS.md')
    if (parts.length) writeFileSync(agentsMd, parts.join('\n\n') + '\n', { mode: 0o600 })
    else rmSync(agentsMd, { force: true })

    // 仅管理清单里记录的服务端文件，保留本机导入的技能。
    const skillsDir = join(engineDir, 'skills')
    mkdirSync(skillsDir, { recursive: true })
    const manifestPath = join(engineDir, '.server-skills.json')
    const previous = existsSync(manifestPath) ? (JSON.parse(readFileSafe(manifestPath)) as string[]) : []
    const current: string[] = []
    const skills = new Map([...this.serverSkills(), ...this.expertSkills].map((s) => [s.id, s]))
    const skillNames = new Map<string, string>()
    for (const s of skills.values()) {
      if (!s.package_dir || !existsSync(s.package_dir)) continue
      if (!s.name || s.name.includes('/') || s.name.includes('\\') || s.name === '..') continue
      const target = join(skillsDir, s.name)
      if (existsSync(target) && !previous.includes(s.name)) continue
      rmSync(target, { recursive: true, force: true })
      cpSync(s.package_dir, target, { recursive: true })
      current.push(s.name)
      skillNames.set(s.id, s.name)
    }
    for (const name of previous) if (!current.includes(name)) rmSync(join(skillsDir, name), { recursive: true, force: true })
    writeFileSync(manifestPath, JSON.stringify(current), { mode: 0o600 })

    // 专家：服务端的写 experts/custom/<id>.json（模型引用使用资源 ID）
    const expertsDir = join(engineDir, 'experts', 'custom')
    mkdirSync(expertsDir, { recursive: true })
    const expertManifestPath = join(engineDir, '.server-experts.json')
    const prevExperts = existsSync(expertManifestPath) ? (JSON.parse(readFileSafe(expertManifestPath)) as string[]) : []
    const curExperts: string[] = []
    for (const e of this.serverExperts()) {
      const m = e.manifest
      if (!m || !/^[a-zA-Z0-9_-]+$/.test(e.id)) continue
      if (existsSync(join(expertsDir, `${e.id}.json`)) && !prevExperts.includes(e.id)) continue
      const rules = (m.rules ?? []).map((r) => r.content.trim()).filter(Boolean)
      const prompt = [m.prompt?.trim() ?? '', ...rules].filter(Boolean).join('\n\n')
      const model = m.default_model_id ? modelId(m.default_model_id) : undefined
      const mcpTools = new Set<string>()
      for (const provider of m.providers ?? []) {
        const allowed = new Set(provider.tool_allowlist ?? []),
          denied = new Set(provider.tool_denylist ?? [])
        const connectors = m.connectors?.filter((connector) => connector.provider_id === provider.provider_id) ?? provider.connectors ?? []
        for (const connector of connectors) {
          if (!isCallableConnector(connector)) continue
          for (const tool of connector.tools) if ((!allowed.size || allowed.has(tool.name)) && !denied.has(tool.name)) mcpTools.add(`${connectorName(connector.id)}/${tool.name}`)
        }
      }
      writeFileSync(
        join(expertsDir, `${e.id}.json`),
        JSON.stringify(
          {
            id: e.id,
            name: e.name,
            description: e.description,
            prompt,
            skills: (m.skills ?? []).map((s) => skillNames.get(s.id) ?? s.name),
            mcp_tools: [...mcpTools],
            ...(model ? { model } : {}),
            enabled: e.available,
          },
          null,
          2,
        ),
        { mode: 0o600 },
      )
      curExperts.push(e.id)
    }
    for (const id of prevExperts) if (!curExperts.includes(id)) rmSync(join(expertsDir, `${id}.json`), { force: true })
    writeFileSync(expertManifestPath, JSON.stringify(curExperts), { mode: 0o600 })
    this.prunePackages()
  }

  private prunePackages(): void {
    const keep = this.packageReferences
    if (!keep || !existsSync(this.packagesDir)) return
    for (const entry of readdirSync(this.packagesDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-zA-Z0-9_-]{1,64}$/.test(entry.name)) continue
      for (const version of readdirSync(join(this.packagesDir, entry.name))) {
        if (/^[a-f0-9]{64}$/.test(version) && !keep.has(`${entry.name}/${version}`)) rmSync(join(this.packagesDir, entry.name, version), { recursive: true, force: true })
      }
    }
  }
}

function readFileSafe(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return '[]'
  }
}
