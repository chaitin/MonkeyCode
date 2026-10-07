import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { load } from 'js-yaml'
import { compareCodePoints, type SkillImportSource } from '@monkeyai/protocol'
import { readSkillPackage } from './skill-package.ts'
import { readZip } from './zip.ts'

/** 只展开父目录的直接子目录；技能内部的 references 等目录仍属于原技能包。 */
export function discoverSkillImports(values: string[]): SkillImportSource[] {
  if (!Array.isArray(values) || values.some((value) => typeof value !== 'string')) throw new Error('Select skill ZIPs or folders')
  const sources = new Map<string, SkillImportSource>()
  function add(path: string, error?: string) {
    if (!sources.has(path)) sources.set(path, { path, name: basename(path) || path, ...(error ? { error } : {}) })
  }
  function hasManifest(path: string): boolean {
    const manifest = lstatSync(join(path, 'SKILL.md'), { throwIfNoEntry: false })
    if (manifest && !manifest.isFile()) throw new Error('SKILL.md must be a regular file')
    return Boolean(manifest)
  }
  for (const value of values) {
    let path = value
    try {
      path = value.startsWith('file:') ? fileURLToPath(value) : value
      if (!isAbsolute(path)) throw new Error('Select skill ZIPs or folders')
      path = resolve(path)
      const stat = lstatSync(path)
      if (stat.isSymbolicLink()) throw new Error('Skill packages cannot include symbolic links')
      path = realpathSync(path)
      if (stat.isFile() || (stat.isDirectory() && hasManifest(path))) {
        add(path)
        continue
      }
      if (!stat.isDirectory()) throw new Error('Select skill ZIPs or folders')
      let found = false
      for (const child of readdirSync(path, { withFileTypes: true }).sort((a, b) => compareCodePoints(a.name, b.name))) {
        if (!child.isDirectory() && !child.isSymbolicLink()) continue
        const directory = join(path, child.name)
        try {
          if (child.isSymbolicLink()) throw new Error('Skill packages cannot include symbolic links')
          if (!hasManifest(directory)) continue
          add(realpathSync(directory))
          found = true
        } catch (error) {
          add(directory, (error as Error).message)
          found = true
        }
      }
      if (!found) add(path, 'skill_import_no_skills')
    } catch (error) {
      add(path, (error as Error).message)
    }
  }
  return [...sources.values()]
}

/** 解析与校验只读取本地包；用户确认后才调用服务端导入接口。 */
export function inspectSkillImports(values: string[]): SkillImportSource[] {
  return discoverSkillImports(values).map((source) => {
    if (source.error) return source
    try {
      const entries = readZip(readSkillPackage(source.path), { maxFiles: 500, maxBytes: 50 * 1024 * 1024 })
      const manifests = entries.filter((entry) => entry.name === 'SKILL.md' || entry.name.endsWith('/SKILL.md'))
      const manifest = manifests[0]
      if (!manifest) throw new Error('skill_import_invalid_manifest')
      if (manifests.length !== 1) throw new Error('skill_import_multiple_manifests')
      if (manifest.data.length > 512 * 1024) throw new Error('SKILL.md exceeds 512 KiB')
      const markdown = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(manifest.data)
      const frontmatter = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)
      if (!frontmatter) throw new Error('skill_import_invalid_manifest')
      let metadata: Record<string, unknown>
      try {
        const value = load(frontmatter[1])
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid metadata')
        metadata = value as Record<string, unknown>
      } catch {
        throw new Error('skill_import_invalid_manifest')
      }
      if (typeof metadata.name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(metadata.name))
        throw new Error('skill_import_invalid_name')
      if (typeof metadata.description !== 'string' || !metadata.description.trim()) throw new Error('skill_import_missing_description')
      const root = manifest.name.slice(0, -'SKILL.md'.length)
      if (entries.some((entry) => !entry.name.startsWith(root))) throw new Error('skill_import_invalid_manifest')
      return { ...source, skillName: metadata.name, description: metadata.description.trim(), fileCount: entries.length }
    } catch (error) {
      return { ...source, error: (error as Error).message }
    }
  })
}
