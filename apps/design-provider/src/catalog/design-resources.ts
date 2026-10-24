/**
 * [INPUT]: 依赖统一设计资源客户端与本地文件系统。
 * [OUTPUT]: 提供风格与设计系统的远程物化：安全目录名、resource.json 清单、按 files 清单写盘。
 * [POS]: 设计资源的本地落盘边界；目录命名与摘要绑定，不再依赖内置 JSON。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { DesignResourceRef, DesignSourceKind } from '@monkeyai/protocol'
import type { DesignResourceClient } from './resource-client.ts'
import { readZip } from '../task/zip.ts'

export interface PreparedDesignResource {
  id: string
  path: string
  files: string[]
}

const MAX_SYSTEM_BYTES = 100 * 1024 * 1024
const MAX_SYSTEM_FILES = 500
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** `<safe-slug>_<hash24>`；先转小写再替换，避免大写字母先被替换成 `-` 而丢首字符。 */
export function resourceDirectoryName(ref: DesignResourceRef, publisherId: string | undefined): string {
  let slug = ref.id.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
  if (!slug) slug = 'resource'
  if (WINDOWS_RESERVED.test(slug)) slug = `r-${slug}`
  const digest = createHash('sha256')
    .update(`${publisherId ?? ''}\u0000${ref.kind}\u0000${ref.id}\u0000${ref.digest}`)
    .digest('hex')
    .slice(0, 24)
  return `${slug}_${digest}`
}

function resourceRoot(root: string, kind: 'styles' | 'design-systems', ref: DesignResourceRef): { directory: string; relative: string } {
  const name = resourceDirectoryName(ref, ref.publisherId)
  const relative = join('resources', kind, name)
  const directory = join(root, relative)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  return { directory, relative }
}

function writeManifest(directory: string, ref: DesignResourceRef, files: string[], snapshot?: string) {
  writeFileSync(join(directory, 'resource.json'), JSON.stringify({
    ...(ref.publisherId ? { publisher_id: ref.publisherId } : {}),
    kind: ref.kind,
    catalog_id: ref.id,
    snapshot: snapshot ?? ref.version,
    content_digest: ref.digest,
    files,
  }, null, 2) + '\n', { mode: 0o600 })
}

function safeEntryPath(path: string): string {
  if (!path || /[\\\x00-\x1f\x7f:]/.test(path) || path.startsWith('/') || path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('设计资源包含不安全的文件路径')
  return path
}

export async function materializeVisualStyle(root: string, ref: DesignResourceRef, resources: DesignResourceClient, source: DesignSourceKind = 'respub'): Promise<PreparedDesignResource> {
  const detail = await resources.detail(source, 'style', ref.id, ref.digest)
  if (detail.ref.digest !== ref.digest) throw new Error('selected_visual_style_is_not_in_the_bundled_catalog_or_has_changed')
  const { directory, relative } = resourceRoot(root, 'styles', ref)
  const lines = [
    `# Selected Visual Style: ${detail.name || ref.id}`,
    '',
    `- ID: \`${ref.id}\``,
    ...(detail.context ? [`- Context: \`${detail.context}\``] : []),
    ...(detail.category ? [`- Category: \`${detail.category}\``] : []),
    `- Direction: ${detail.description || ''}`,
    '',
    '## Usage contract',
    '',
    "This is the user-selected visual direction. Before creating the artifact, turn it into concrete project rules for color, typography, spacing, composition, imagery, decoration, motion, and explicit avoidances. Record those decisions in the project's `DESIGN.md` and keep them stable across every page or screen. Do not treat the catalog preview as an asset.",
    '',
    'If a design system is also selected, its `DESIGN.md` and token files provide the concrete brand primitives; this visual style controls composition, mood, and expression without replacing those primitives.',
    '',
  ]
  writeFileSync(join(directory, 'STYLE.md'), lines.join('\n'), { mode: 0o600 })
  writeManifest(directory, ref, ['STYLE.md'])
  return { id: ref.id, path: relative.split('\\').join('/'), files: ['STYLE.md'] }
}

export async function materializeDesignSystem(root: string, ref: DesignResourceRef, resources: DesignResourceClient, source: DesignSourceKind = 'respub'): Promise<PreparedDesignResource> {
  const detail = await resources.detail(source, 'design-system', ref.id, ref.digest)
  if (detail.ref.digest !== ref.digest) throw new Error('selected_design_system_is_not_in_the_bundled_catalog_or_has_changed')
  const archive = await resources.download(source, ref)
  if (archive.bytes.byteLength > MAX_SYSTEM_BYTES) throw new Error('design_system_package_too_large')
  const entries = readZip(Buffer.from(archive.bytes), { maxFiles: MAX_SYSTEM_FILES })
  // 上游包会把内容放进 design-system-<id>/；全部条目同前缀时剥掉这一层，让目录根就是包内容。
  const wrapper = `design-system-${ref.id}/`
  const wrapped = entries.length > 0 && entries.every(entry => entry.name.startsWith(wrapper))
  const declared = new Map((detail.files ?? []).map(file => [safeEntryPath(file.path), file]))
  const { directory, relative } = resourceRoot(root, 'design-systems', ref)
  const written: string[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const name = safeEntryPath(wrapped ? entry.name.slice(wrapper.length) : entry.name)
    const folded = name.normalize('NFC').toLowerCase()
    if (seen.has(folded)) throw new Error('设计资源包含重复文件路径')
    seen.add(folded)
    // 清单里的路径可能带包装前缀，两种写法都认，摘要仍逐文件核对。
    const expected = declared.get(name) ?? declared.get(entry.name)
    if (expected) {
      const actual = createHash('sha256').update(entry.data).digest('hex')
      if (`sha256:${actual}` !== expected.sha256 || entry.data.length !== expected.size) throw new Error('design_system_file_digest_mismatch')
    }
    const destination = join(directory, name)
    mkdirSync(dirname(destination), { recursive: true, mode: 0o700 })
    // 重复物化是缓存命中：同摘要内容不重写，符号链接一律拒绝。
    if (existsSync(destination)) {
      if (lstatSync(destination).isSymbolicLink()) throw new Error('design_system_path_must_be_a_regular_file')
      if (readFileSync(destination).equals(entry.data)) { written.push(name); continue }
    }
    writeFileSync(destination, entry.data, { mode: 0o600 })
    written.push(name)
  }
  // DESIGN.md 正文以详情 content 为准；ZIP 内同名文件只作为回退。
  if (typeof detail.content === 'string' && detail.content) {
    writeFileSync(join(directory, 'DESIGN.md'), detail.content, { mode: 0o600 })
    if (!written.includes('DESIGN.md')) written.push('DESIGN.md')
  }
  if (!written.length) throw new Error('design_system_package_empty')
  writeManifest(directory, ref, written)
  return { id: ref.id, path: relative.split('\\').join('/'), files: written }
}
