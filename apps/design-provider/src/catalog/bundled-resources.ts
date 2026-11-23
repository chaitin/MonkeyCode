/**
 * [INPUT]: 依赖仓库内置的风格、设计系统与系统包 JSON。
 * [OUTPUT]: 按类型、ID、版本、摘要和可选发布者识别内置引用。提供离线设计资源客户端：风格/系统目录与详情、媒体缩略图路径、按包生成的 ZIP。
 * [POS]: 按引用确认内置资源。远程目录全部不可用时，目录查询可展示内置条目。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import type { DesignCatalogOrigin, DesignCatalogItem, DesignFileRef, DesignResourceKind, DesignResourceRef, DesignSourceKind, DesignTaxonomy } from '@monkeyai/protocol'
import { DESIGN_NOT_CONFIGURED, type DesignResourceClient, type ListParams } from './resource-client.ts'
import stylesJson from './design-styles.json' with { type: 'json' }
import systemsJson from './design-systems.json' with { type: 'json' }
import packagesJson from './design-system-packages.json' with { type: 'json' }

interface BundledStyle {
  id: string
  context: string
  slug: string
  title: string
  description: string
  variant: string
  category: string
  preview?: { url?: string; alt?: string } | string
  recommended?: boolean
}

interface BundledSystem {
  id: string
  name: string
  category: string
  description: string
  surface?: string
  colors?: string[]
  capabilities?: string[]
  digest: string
}

interface BundledPackageFileSet {
  digest: string
  files: Record<'DESIGN.md' | 'tokens.css' | 'components.html', string>
}

const styles = stylesJson as unknown as BundledStyle[]
const systems = systemsJson as unknown as BundledSystem[]
const packages = packagesJson as unknown as Record<string, BundledPackageFileSet>

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
/** 旧算法：风格摘要按整条 JSON 计算，版本取摘要前 12 位。 */
const styleDigest = (style: BundledStyle) => `sha256:${sha256(JSON.stringify(style))}`
const versionOf = (digest: string) => `catalog-${digest.slice(7, 19)}`

export function bundledStyleRef(id: string): DesignResourceRef | undefined {
  const style = styles.find(item => item.id === id)
  return style ? { kind: 'style', id, version: versionOf(styleDigest(style)), digest: styleDigest(style) } : undefined
}

export function bundledDesignSystemRef(id: string): DesignResourceRef | undefined {
  const system = systems.find(item => item.id === id)
  return system ? { kind: 'design-system', id, version: versionOf(system.digest), digest: system.digest } : undefined
}

interface DesignResourceTarget {
  client: DesignResourceClient
  source: DesignSourceKind
}

export type ResolveDesignResource = (ref: DesignResourceRef) => Promise<DesignResourceTarget>

/** 只有内置目录自己的完整引用可以直接读取随包文件。旧引用允许省略发布者。 */
export async function selectDesignResource(options: {
  resources: DesignResourceClient
  bundled?: DesignResourceClient
  source(): Promise<DesignCatalogOrigin>
}, ref: DesignResourceRef): Promise<DesignResourceTarget> {
  if (options.bundled && ref.version.startsWith('catalog-') && (!ref.publisherId || ref.publisherId === 'bundled')) {
    const local = ref.kind === 'style' ? bundledStyleRef(ref.id)
      : ref.kind === 'design-system' ? bundledDesignSystemRef(ref.id) : undefined
    if (local?.version === ref.version && local.digest === ref.digest) return { client: options.bundled, source: 'monkeyai' }
  }
  const source = await options.source()
  if (source !== 'bundled') return { client: options.resources, source }
  throw new Error(DESIGN_NOT_CONFIGURED)
}

function styleItem(style: BundledStyle): DesignCatalogItem {
  return {
    ref: bundledStyleRef(style.id)!,
    name: style.title,
    description: style.description,
    category: style.category,
    context: style.context,
    ...(style.recommended === undefined ? {} : { recommended: style.recommended }),
    previewUrl: `/design-styles/${style.id}.webp`,
  }
}

function packageFiles(id: string): Record<'DESIGN.md' | 'tokens.css' | 'components.html', string> | undefined {
  return packages[id]?.files
}

function systemItem(system: BundledSystem): DesignCatalogItem {
  const files = packageFiles(system.id)
  const list: DesignFileRef[] | undefined = files
    ? (Object.entries(files) as [keyof typeof files, string][]).map(([path, body]) => ({
        path,
        sha256: `sha256:${sha256(body)}`,
        size: Buffer.byteLength(body),
        mime: path.endsWith('.css') ? 'text/css' : path.endsWith('.html') ? 'text/html' : 'text/markdown',
        role: 'source',
      }))
    : undefined
  return {
    ref: bundledDesignSystemRef(system.id)!,
    name: system.name,
    description: system.description,
    category: system.category,
    ...(system.colors ? { colors: system.colors } : {}),
    ...(system.capabilities ? { capabilities: system.capabilities } : {}),
    ...(list ? { files: list } : {}),
    ...(files ? { content: files['DESIGN.md'] } : {}),
  }
}

function matches(text: string, query: string): boolean {
  return !query || text.toLocaleLowerCase().includes(query.toLocaleLowerCase())
}

/** 只有 zip 下载在桌面端有实际需求；内置系统包按存储方式现场打包，不引入压缩依赖。 */
function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  }
  return (crc ^ 0xffffffff) >>> 0
}

function storedZip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, body] of Object.entries(files)) {
    const data = Buffer.from(body)
    const nameBytes = Buffer.from(name)
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6); local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10); local.writeUInt16LE(0, 12); local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26); local.writeUInt16LE(0, 28)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, data)
    centrals.push(central, nameBytes)
    offset += local.length + nameBytes.length + data.length
  }
  const table = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(table.length, 12); end.writeUInt32LE(offset, 16)
  const archive = Buffer.concat([...locals, table, end])
  return archive
}

/**
 * 内置资源客户端。source 参数被忽略：内置资源没有 respub/本地之分，
 * 由调用方在确定远程不可用后整体切换到它。
 */
export function createBundledResources(): DesignResourceClient {
  const unavailable = () => Object.assign(new Error('bundled_resource_not_found'), { code: 'resource_not_found' })
  return {
    async snapshot(source: DesignSourceKind) {
      return { source: { kind: source, baseUrl: '', publisherId: 'bundled' }, schemaVersion: 1, digestSchema: 'design-content-v1' }
    },
    async list(_source, kind: DesignResourceKind, params: ListParams = {}) {
      const query = (params.q ?? '').trim()
      // 内置资源不含模板：模板区应显示"无法获取设计资源"，而不是误导性的空分类。
      if (kind === 'template' || kind === 'direction') throw new Error(DESIGN_NOT_CONFIGURED)
      if (kind === 'style') {
        return styles.filter(style => matches(`${style.title} ${style.description} ${style.category}`, query)
          && (!params.category || style.category === params.category)
          && (!params.context || style.context === params.context)).map(styleItem)
      }
      if (kind === 'design-system') {
        return systems.filter(system => matches(`${system.name} ${system.description} ${system.category}`, query)
          && (!params.category || system.category === params.category)).map(systemItem)
      }
      return []
    },
    async detail(_source, kind, id) {
      if (kind === 'style') {
        const style = styles.find(item => item.id === id)
        if (!style) throw unavailable()
        return styleItem(style)
      }
      if (kind === 'design-system') {
        const system = systems.find(item => item.id === id)
        if (!system) throw unavailable()
        return systemItem(system)
      }
      throw unavailable()
    },
    async download(_source, ref) {
      const files = packageFiles(ref.id)
      if (!files) throw unavailable()
      const archive = storedZip(files)
      return { bytes: archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength) as ArrayBuffer, etag: sha256(archive.toString('binary')) }
    },
    async media(_source, ref) {
      return { url: `/design-styles/${ref.id}.webp`, expiresAt: '' }
    },
    async mediaUrl(value) {
      return { url: value, expiresAt: '' }
    },
    async isTrustedUrl(value) {
      return styles.some(style => value === `/design-styles/${style.id}.webp`)
    },
    async available() {
      return { respub: false, monkeyai: false, bundled: true }
    },
    async taxonomy(): Promise<DesignTaxonomy> {
      return { modes: [], categories: [], mode_categories: [], resource_categories: [] }
    },
  }
}
