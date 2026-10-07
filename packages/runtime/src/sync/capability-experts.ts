import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import type { ExpertSummary, LocalExpertDefinition } from '@monkeyai/protocol'
import type { CapabilityExpert } from '../capabilities/sessions.ts'
import { skillMeta } from '../engines/ohmyagent/config.ts'
import type { ZipEntry } from '../store/zip.ts'

// 能力随清单带来的专家包（清单的 provides.experts，docs/RUNTIME-ARCHITECTURE.md 4.1）：从能力给的本机目录读出来，
// 校验后由 ResourceLibrary 发布进专家目录。包的格式就是原来内置设计专家的格式：bundle.json 指向 expert.json。

export interface ExpertBundleManifest {
  schema_version: 1
  kind: 'expert'
  id: string
  version: string
  entry: string
  requires: { host_tools: string[]; agent_mcp_servers: string[] }
}

interface ExpertManifest {
  schema_version: 1
  id: string
  name: string
  description?: string
  category?: string
  tags?: string[]
  prompt_file: string
  builtin_tools?: { whitelist?: string[]; blacklist?: string[] }
  rules?: Array<{ name: string; path: string }>
  skills?: Array<{ path: string }>
  connector_providers?: unknown[]
}

export interface LoadedExpert {
  files: ZipEntry[]
  definition: LocalExpertDefinition
  skills: ExpertSummary['skills']
  bundle: ExpertBundleManifest
  digest: string
}

function entries(root: string, directory = root): ZipEntry[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const absolute = join(directory, entry.name)
    if (entry.isSymbolicLink()) throw new Error('capability_expert_symlink')
    if (entry.isDirectory()) return entries(root, absolute)
    if (!entry.isFile()) throw new Error('capability_expert_special_file')
    return [{ name: relative(root, absolute).split('\\').join('/'), data: readFileSync(absolute) }]
  })
}

function bundleDigest(files: ZipEntry[]): string {
  const hash = createHash('sha256')
  for (const file of [...files].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    hash.update(String(Buffer.byteLength(file.name))).update(':').update(file.name)
    hash.update(String(file.data.length)).update(':').update(file.data)
  }
  return hash.digest('hex')
}

function text(files: Map<string, Buffer>, path: string): string {
  if (!path || path.startsWith('/') || path.split('/').includes('..')) throw new Error('capability_expert_path')
  const data = files.get(path)
  if (!data) throw new Error('capability_expert_missing_file: ' + path)
  return data.toString('utf8')
}

/** 读出并校验一个能力专家包；包里声明要用的工具与服务必须都是这项能力提供的 */
export function loadCapabilityExpert(source: CapabilityExpert): LoadedExpert {
  const files = entries(resolve(source.dir))
  const byName = new Map(files.map(file => [file.name, file.data]))
  const bundle = JSON.parse(text(byName, 'bundle.json')) as ExpertBundleManifest
  if (bundle.schema_version !== 1 || bundle.kind !== 'expert' || bundle.id !== source.id || !/^\d+\.\d+\.\d+$/.test(bundle.version) || bundle.entry !== 'expert.json' || !Array.isArray(bundle.requires?.host_tools) || !Array.isArray(bundle.requires?.agent_mcp_servers)) throw new Error('capability_expert_bundle')
  if (byName.has('package.json') && (JSON.parse(text(byName, 'package.json')) as { version?: unknown }).version !== bundle.version) throw new Error('capability_expert_package')
  if (bundle.requires.host_tools.some(tool => !source.tools.includes(tool)) || bundle.requires.agent_mcp_servers.some(server => !source.servers.includes(server))) throw new Error('capability_expert_requirements')
  const manifest = JSON.parse(text(byName, bundle.entry)) as ExpertManifest
  if (manifest.schema_version !== 1 || manifest.id !== bundle.id || !manifest.name?.trim() || !manifest.prompt_file) throw new Error('capability_expert_manifest')
  if (manifest.connector_providers?.length) throw new Error('capability_expert_connector')
  for (const rule of manifest.rules ?? []) text(byName, rule.path)
  const skills = (manifest.skills ?? []).map(ref => {
    const meta = skillMeta(text(byName, ref.path.replace(/\/$/, '') + '/SKILL.md'))
    return { id: `builtin/${meta.name}`, name: meta.name, description: meta.description, invokable: meta.invokable }
  })
  const definition: LocalExpertDefinition = {
    id: manifest.id,
    name: manifest.name,
    description: manifest.description ?? '',
    ...(manifest.category ? { category: manifest.category } : {}),
    ...(manifest.tags ? { tags: manifest.tags } : {}),
    prompt: text(byName, manifest.prompt_file),
    default_model: '',
    builtin_tools: manifest.builtin_tools ?? {},
    skill_ids: skills.map(skill => skill.id),
    rule_ids: [],
    connectors: [],
  }
  return { files, definition, skills, bundle, digest: bundleDigest(files) }
}
