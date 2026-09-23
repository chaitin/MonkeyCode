import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative, resolve } from 'node:path'
import { DESIGN_CANVAS_TOOLS, type ExpertSummary, type LocalExpertDefinition } from '@monkeyai/protocol'
import { skillMeta } from '../engines/ohmyagent/config.ts'
import type { ZipEntry } from '../store/zip.ts'

export const BUILTIN_DESIGN_EXPERT_ID = 'monkeyai-design'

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

function entries(root: string, directory = root): ZipEntry[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const absolute = join(directory, entry.name)
    if (entry.isSymbolicLink()) throw new Error('builtin_design_expert_symlink')
    if (entry.isDirectory()) return entries(root, absolute)
    if (!entry.isFile()) throw new Error('builtin_design_expert_special_file')
    return [{ name: relative(root, absolute).split('\\').join('/'), data: readFileSync(absolute) }]
  })
}

function bundleDigest(files: ZipEntry[]): string {
  const hash = createHash('sha256')
  for (const file of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    hash.update(String(Buffer.byteLength(file.name))).update(':').update(file.name)
    hash.update(String(file.data.length)).update(':').update(file.data)
  }
  return hash.digest('hex')
}

function text(files: Map<string, Buffer>, path: string): string {
  if (!path || path.startsWith('/') || path.split('/').includes('..')) throw new Error('builtin_design_expert_path')
  const data = files.get(path)
  if (!data) throw new Error('builtin_design_expert_missing_file: ' + path)
  return data.toString('utf8')
}

export function builtinDesignExpert(sourceDir = process.env.MONKEYAI_DESIGN_EXPERT_DIR || fileURLToPath(new URL('../../../design-expert/', import.meta.url))): {
  files: ZipEntry[]
  definition: LocalExpertDefinition
  skills: ExpertSummary['skills']
  bundle: ExpertBundleManifest
  digest: string
} {
  const root = resolve(sourceDir)
  const files = entries(root)
  const byName = new Map(files.map(file => [file.name, file.data]))
  const bundle = JSON.parse(text(byName, 'bundle.json')) as ExpertBundleManifest
  const packageManifest = JSON.parse(text(byName, 'package.json')) as { name?: unknown; version?: unknown }
  if (bundle.schema_version !== 1 || bundle.kind !== 'expert' || bundle.id !== BUILTIN_DESIGN_EXPERT_ID || !/^\d+\.\d+\.\d+$/.test(bundle.version) || bundle.entry !== 'expert.json' || !Array.isArray(bundle.requires?.host_tools) || !Array.isArray(bundle.requires?.agent_mcp_servers)) throw new Error('builtin_design_expert_bundle')
  if (packageManifest.name !== '@monkeyai/design-expert' || packageManifest.version !== bundle.version) throw new Error('builtin_design_expert_package')
  if (new Set(bundle.requires.host_tools).size !== bundle.requires.host_tools.length || bundle.requires.host_tools.length !== DESIGN_CANVAS_TOOLS.length || DESIGN_CANVAS_TOOLS.some(tool => !bundle.requires.host_tools.includes(tool))) throw new Error('builtin_design_expert_capabilities')
  const manifest = JSON.parse(text(byName, bundle.entry)) as ExpertManifest
  if (manifest.schema_version !== 1 || manifest.id !== bundle.id || !manifest.name?.trim() || !manifest.prompt_file) throw new Error('builtin_design_expert_manifest')
  if (manifest.connector_providers?.length) throw new Error('builtin_design_expert_connector')
  for (const rule of manifest.rules ?? []) text(byName, rule.path)
  const skills = (manifest.skills ?? []).map(ref => {
    const markdown = text(byName, ref.path.replace(/\/$/, '') + '/SKILL.md')
    const meta = skillMeta(markdown)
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
