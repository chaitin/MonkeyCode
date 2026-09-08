import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

// 还留在引擎目录里的用户内容：我的专家（experts/custom/*.json）和我的技能（skills/<name>/）。
// 模型在服务端；MCP、额外目录、我的规则在 profile 配置文件中。引擎目录 <profile>/runtime/ohmyagent 由运行时独占。

export const engineDirOf = (profileDir: string) => join(profileDir, 'runtime', 'ohmyagent')

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}
function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
}

// ---------- 规则 ----------

export function getRules(profileDir: string): string {
  try {
    return readFileSync(join(engineDirOf(profileDir), 'AGENTS.md'), 'utf8')
  } catch {
    return ''
  }
}

export function setRules(profileDir: string, content: string): void {
  const dir = engineDirOf(profileDir)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'AGENTS.md')
  if (!content.trim()) rmSync(path, { force: true })
  else writeFileSync(path, content.endsWith('\n') ? content : content + '\n', { mode: 0o600 })
}

// ---------- 专家画像（引擎的 expert） ----------
// 用户自建的放 <engineDir>/experts/custom/<id>.json，引擎按会话加载；内置专家由运行时经 expert/list 拿。

export interface Expert {
  id: string
  name: string
  description: string
  category?: string
  tags?: string[]
  prompt: string
  skills: string[]
  tools: string[]
  mcp_tools: string[]
  model: string
  source: 'builtin' | 'user' | 'server'
}

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const expertsDirOf = (profileDir: string) => join(engineDirOf(profileDir), 'experts', 'custom')

export function getExperts(profileDir: string): Expert[] {
  const dir = expertsDirOf(profileDir)
  const out: Expert[] = []
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.json')) continue
      const p = readJson<Partial<Expert>>(join(dir, f))
      if (!p) continue
      const id = p.id || f.slice(0, -5)
      out.push({
        id,
        name: p.name || id,
        description: p.description ?? '',
        category: p.category,
        tags: Array.isArray(p.tags) ? p.tags : undefined,
        prompt: typeof p.prompt === 'string' && !p.prompt.startsWith('@file:') ? p.prompt : '',
        skills: Array.isArray(p.skills) ? p.skills : [],
        tools: Array.isArray(p.tools) ? p.tools : [],
        mcp_tools: Array.isArray(p.mcp_tools) ? p.mcp_tools : [],
        model: p.model ?? '',
        source: 'user',
      })
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

export function setExperts(profileDir: string, experts: Omit<Expert, 'source'>[], reservedIds: Set<string> = new Set()): Expert[] {
  const dir = expertsDirOf(profileDir)
  mkdirSync(dir, { recursive: true })
  const keep = new Set<string>()
  for (const e of experts) {
    const id = e.id.trim().toLowerCase()
    if (!ID_RE.test(id) || reservedIds.has(id)) continue
    keep.add(id)
    writeJson(join(dir, `${id}.json`), {
      id,
      name: e.name?.trim() || id,
      description: e.description?.trim() ?? '',
      ...(e.category ? { category: e.category } : {}),
      ...(e.tags?.length ? { tags: e.tags } : {}),
      prompt: e.prompt ?? '',
      ...(e.skills?.length ? { skills: e.skills } : {}),
      ...(e.tools?.length ? { tools: e.tools } : {}),
      ...(e.mcp_tools?.length ? { mcp_tools: e.mcp_tools } : {}),
      ...(e.model ? { model: e.model } : {}),
    })
  }
  for (const f of readdirSync(dir)) {
    if (f.endsWith('.json') && !reservedIds.has(f.slice(0, -5)) && !keep.has(f.slice(0, -5))) rmSync(join(dir, f), { force: true })
  }
  return getExperts(profileDir)
}

// ---------- 技能 ----------

export interface SkillInfo {
  name: string
  description: string
  path: string
}

function parseSkillMeta(md: string): { name?: string; description?: string } {
  const m = md.match(/^---\n([\s\S]*?)\n---/)
  if (!m) return {}
  const out: { name?: string; description?: string } = {}
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^(name|description):\s*(.*)$/)
    if (kv) out[kv[1] as 'name' | 'description'] = kv[2].trim().replace(/^["']|["']$/g, '')
  }
  return out
}

export const skillsDirOf = (profileDir: string) => join(engineDirOf(profileDir), 'skills')

export function getSkills(profileDir: string): SkillInfo[] {
  const dir = skillsDirOf(profileDir)
  if (!existsSync(dir)) return []
  const out: SkillInfo[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const md = join(p, 'SKILL.md')
    if (!statSync(p).isDirectory() || !existsSync(md)) continue
    const meta = parseSkillMeta(readFileSync(md, 'utf8'))
    out.push({ name: meta.name || name, description: meta.description ?? '', path: p })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** 以实际物化清单区分来源，团队资源同名时仍保留本机原有技能。 */
export function getMySkills(profileDir: string): SkillInfo[] {
  const names = readJson<string[]>(join(engineDirOf(profileDir), '.server-skills.json')) ?? []
  const managed = new Set(names)
  return getSkills(profileDir).filter((skill) => !managed.has(basename(skill.path)))
}

/** 把一个含 SKILL.md 的目录复制进技能目录（同名覆盖） */
export function importSkill(profileDir: string, sourceDir: string): SkillInfo[] {
  if (!existsSync(join(sourceDir, 'SKILL.md'))) throw new Error('目录里没有 SKILL.md')
  const target = join(skillsDirOf(profileDir), basename(sourceDir))
  rmSync(target, { recursive: true, force: true })
  mkdirSync(skillsDirOf(profileDir), { recursive: true })
  cpSync(sourceDir, target, { recursive: true })
  return getSkills(profileDir)
}

export function removeSkill(profileDir: string, name: string): SkillInfo[] {
  const target = getSkills(profileDir).find((s) => s.name === name || basename(s.path) === name)
  if (target) rmSync(target.path, { recursive: true, force: true })
  return getSkills(profileDir)
}
