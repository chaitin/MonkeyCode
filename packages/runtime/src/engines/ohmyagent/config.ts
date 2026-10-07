import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { load } from 'js-yaml'
import { compareCodePoints, compareNames, isInfrastructureTool, migrateToolFilter } from '@monkeyai/protocol'
import type { LocalExpertDefinition, ResourceOwnership, ToolFilter } from '@monkeyai/protocol'
import { readJson, writeJson } from '../../store/files.ts'
import { localExpertsFile, localSkillsDir, resourceRoot } from '../../store/resource-paths.ts'
import { publishPackage } from '../../store/resource-package.ts'
import { readSkillPackage } from '../../store/skill-package.ts'
import { readZip, type ZipEntry } from '../../store/zip.ts'

export const engineDirOf = resourceRoot
export const skillsDirOf = localSkillsDir
const expertsFile = localExpertsFile

export interface Expert extends LocalExpertDefinition, ResourceOwnership {
  source: 'user' | 'server'
}

export function toolFilter(input: ToolFilter): ToolFilter {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['whitelist', 'blacklist'].includes(k))) throw new Error('Invalid tool filter')
  const out: ToolFilter = {}
  for (const key of ['whitelist', 'blacklist'] as const) {
    const names = input[key] ?? []
    if (!Array.isArray(names) || names.some(n => typeof n !== 'string' || !n || n !== n.trim() || n.startsWith('mcp__') || isInfrastructureTool(n))) throw new Error('Invalid builtin tool name')
    out[key] = [...new Set(names)].sort()
  }
  return out
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value) || value.some(v => typeof v !== 'string' || !v.trim())) throw new Error('Expected resource IDs')
  return [...new Set(value as string[])]
}

export function getExperts(profileDir: string): Expert[] {
  const path = expertsFile(profileDir)
  if (!existsSync(path)) return []
  const value = JSON.parse(readFileSync(path, 'utf8')) as LocalExpertDefinition[]
  if (!Array.isArray(value)) throw new Error('Invalid local expert catalog')
  return value.map(e => ({ ...e, builtin_tools: migrateToolFilter(e.builtin_tools), source: 'user' as const, origin: 'local' as const, scope: 'mine' as const })).sort((a, b) => compareCodePoints(a.id, b.id))
}

export function setExperts(profileDir: string, experts: LocalExpertDefinition[], reservedIds = new Set<string>()): Expert[] {
  if (!Array.isArray(experts)) throw new Error('Invalid expert catalog')
  const ids = new Set<string>()
  const clean = experts.map(e => {
    const id = e.id?.trim()
    if (!id || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || reservedIds.has(id) || ids.has(id)) throw new Error('Invalid or duplicate expert ID')
    if (!e.name?.trim() || typeof e.prompt !== 'string' || !e.prompt.trim() || typeof e.default_model !== 'string') throw new Error('Expert needs a name and prompt')
    if (!Array.isArray(e.connectors)) throw new Error('Invalid connector dependencies')
    ids.add(id)
    const connectors = e.connectors.map(p => {
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(p.connector_id) || p.required !== undefined && typeof p.required !== 'boolean') throw new Error('Invalid connector dependency')
      return { connector_id: p.connector_id.toLowerCase(), required: p.required ?? false, tool_allowlist: strings(p.tool_allowlist ?? []), tool_denylist: strings(p.tool_denylist ?? []) }
    })
    if (new Set(connectors.map(p => p.connector_id)).size !== connectors.length) throw new Error('Duplicate connector dependency')
    return {
      id, name: e.name.trim(), description: e.description?.trim() ?? '', prompt: e.prompt,
      ...(e.category ? { category: e.category } : {}), ...(e.tags ? { tags: strings(e.tags) } : {}),
      default_model: e.default_model, builtin_tools: toolFilter(e.builtin_tools),
      skill_ids: strings(e.skill_ids), rule_ids: strings(e.rule_ids), connectors,
    }
  })
  writeJson(expertsFile(profileDir), clean)
  return getExperts(profileDir)
}

export interface SkillInfo {
  id: string
  name: string
  description: string
  path: string
  version: string
  origin: 'local'
  scope: 'mine'
  error?: string
}

export function skillMeta(markdown: string): { name: string; description: string; invokable: boolean } {
  const match = markdown.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)(?:\r?\n|$)/)
  const meta = match ? load(match[1]) as { name?: unknown; description?: unknown; visibility?: unknown } : null
  if (!meta || typeof meta.name !== 'string' || !meta.name.trim() || typeof meta.description !== 'string') throw new Error('Invalid SKILL.md metadata')
  return { name: meta.name, description: meta.description, invokable: meta.visibility !== 'internal' && !/[\s/\\]/u.test(meta.name) }
}

export function getMySkills(profileDir: string): SkillInfo[] {
  const dir = skillsDirOf(profileDir)
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).flatMap(e => {
    const folder = join(dir, e.name)
    const metadata = readJson<{ version: string; name: string; description: string }>(join(folder, 'resource.json'))
    if (!metadata) return []
    const version = metadata.version
    if (!/^[a-f0-9]{64}$/.test(version)) throw new Error('Invalid local skill version')
    return [{ id: 'skill/local/' + e.name, name: metadata.name, description: metadata.description, path: join(folder, version), version, origin: 'local' as const, scope: 'mine' as const }]
  }).sort((a, b) => compareNames(a.name, b.name))
}

/** 本机技能的版本号换成按码点序算的新版本号：发布一份新版本目录、改写记录；内容不变 */
export function migrateLocalSkill(skill: SkillInfo, entries: ZipEntry[]): SkillInfo {
  const target = dirname(skill.path)
  const published = publishPackage(target, entries)
  const record = readJson<Record<string, unknown>>(join(target, 'resource.json')) ?? {}
  writeJson(join(target, 'resource.json'), { ...record, version: published.version })
  return { ...skill, path: published.path, version: published.version }
}

export function importSkill(profileDir: string, sourceDir: string): SkillInfo[] {
  const entries = readZip(readSkillPackage(sourceDir), { maxFiles: 500, maxBytes: 50 * 1024 * 1024 })
  const manifest = entries.find(e => e.name === 'SKILL.md')
  if (!manifest) throw new Error('目录里没有 SKILL.md')
  const meta = skillMeta(manifest.data.toString('utf8'))
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(meta.name)) throw new Error('Invalid skill name')
  const target = join(skillsDirOf(profileDir), meta.name)
  const published = publishPackage(target, entries)
  writeJson(join(target, 'resource.json'), { id: 'skill/local/' + meta.name, ...meta, version: published.version, origin: 'local', scope: 'mine' })
  return getMySkills(profileDir)
}

export function removeSkill(profileDir: string, id: string): SkillInfo[] {
  const target = getMySkills(profileDir).find(s => s.id === id || s.name === id)
  if (target) rmSync(join(dirname(target.path), 'resource.json'), { force: true })
  return getMySkills(profileDir)
}
