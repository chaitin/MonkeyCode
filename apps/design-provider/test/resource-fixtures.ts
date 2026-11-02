/**
 * [INPUT]: 依赖协议资源类型与最小 ZIP 写入。
 * [OUTPUT]: 提供离线的资源客户端替身：固定网页、演示、图片和视频风格、设计系统 ZIP、模板与 taxonomy。
 * [POS]: design-provider 测试夹具；不访问网络，不依赖仓库内置 JSON。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { deflateRawSync } from 'node:zlib'
import type { DesignCatalogItem, DesignFileRef, DesignResourceKind, DesignResourceRef, DesignResourceSnapshot, DesignSourceKind, DesignTaxonomy } from '@monkeyai/protocol'
import type { DesignResourceClient, ListParams } from '../src/catalog/resource-client.ts'

const digestOf = (value: unknown) => `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`

export const STYLE_FIXTURES = [
  { id: 'prototype-swiss-minimal', title: 'Swiss minimal', description: 'Precise grid, red geometric accents, and disciplined whitespace.', context: 'prototype', category: 'minimal', variant: 'light' },
  { id: 'prototype-quiet-saas', title: 'Quiet SaaS', description: 'Low-contrast enterprise surfaces with calm typography.', context: 'prototype', category: 'saas', variant: 'light' },
  { id: 'image-poster-neon-cyber', title: 'Neon poster', description: 'Neon contrast and bold poster typography.', context: 'image', category: 'poster', variant: 'dark' },
  { id: 'video-swiss-pulse', title: 'Swiss pulse', description: 'Precise typography and rhythmic motion.', context: 'video', category: 'minimal', variant: 'light' },
  { id: 'deck-bento', title: 'Bento deck', description: 'Modular bento grid for presentation decks.', context: 'deck', category: 'modular', variant: 'dark' },
] as const

const SYSTEM_FILES: Record<string, Record<'DESIGN.md' | 'tokens.css' | 'components.html', string>> = {
  apple: {
    'DESIGN.md': '# Apple\n\nApple Human Interface Guidelines contract.\n',
    'tokens.css': ':root { --accent: #0071e3; }\n',
    'components.html': '<html><body><button>Action</button></body></html>\n',
  },
  'linear-app': {
    'DESIGN.md': '# Linear\n\nPrecise product interface.\n',
    'tokens.css': ':root { --bg: #0f1011; }\n',
    'components.html': '<html><body><nav>Linear</nav></body></html>\n',
  },
}

const TEMPLATES: DesignCatalogItem[] = [
  { ref: { kind: 'template', id: 'landing', version: 'current', digest: digestOf('landing') }, name: 'Landing', description: 'Landing page', templateKind: 'bundle', downloadable: true },
  { ref: { kind: 'template', id: 'logo-a', version: 'current', digest: digestOf('logo-a') }, name: 'Logo A', description: 'Logo', templateKind: 'prompt', downloadable: false },
]

function snapshot(source: DesignSourceKind): DesignResourceSnapshot {
  return {
    source: { kind: source, baseUrl: source === 'respub' ? 'https://hub.example.com/api/design' : 'https://demo.example.com/api/v1/design-resources', publisherId: 'pub-1' },
    ...(source === 'respub' ? { revision: 'a'.repeat(64) } : { releaseId: 'rel-1' }),
    schemaVersion: 1,
    digestSchema: 'design-content-v1',
  }
}

function styleItem(style: typeof STYLE_FIXTURES[number]): DesignCatalogItem {
  return { ref: { kind: 'style', id: style.id, version: 'release:rel-1', digest: digestOf(style), publisherId: 'pub-1' }, name: style.title, description: style.description, category: style.category, context: style.context }
}

function systemItem(id: string, files: Record<string, string>): DesignCatalogItem {
  const list: DesignFileRef[] = Object.entries(files).map(([path, body]) => ({ path, sha256: `sha256:${createHash('sha256').update(body).digest('hex')}`, size: Buffer.byteLength(body), mime: path.endsWith('.css') ? 'text/css' : path.endsWith('.html') ? 'text/html' : 'text/markdown', role: 'source' }))
  return { ref: { kind: 'design-system', id, version: 'release:rel-1', digest: digestOf(Object.entries(files)), publisherId: 'pub-1' }, name: id, description: `${id} system`, files: list, content: files['DESIGN.md'] ?? '' }
}

/** 最小 stored ZIP：只用于测试夹具。 */
export function storedZip(files: Record<string, string>): Buffer {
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
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0, 8); central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12); central.writeUInt16LE(0, 14); central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28); central.writeUInt16LE(0, 30); central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34); central.writeUInt16LE(0, 36); central.writeUInt32LE(0, 38); central.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, data)
    centrals.push(central, nameBytes)
    offset += local.length + nameBytes.length + data.length
  }
  const centralBytes = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(Object.keys(files).length, 8); eocd.writeUInt16LE(Object.keys(files).length, 10)
  eocd.writeUInt32LE(centralBytes.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, centralBytes, eocd])
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  }
  return (crc ^ 0xffffffff) >>> 0
}

export function createFixtureResources(): DesignResourceClient {
  return {
    snapshot: async source => snapshot(source),
    async list(_source, kind, params: ListParams = {}) {
      if (kind === 'style') {
        const q = (params.q ?? '').toLowerCase()
        return STYLE_FIXTURES.filter(style => (!q || `${style.title} ${style.description}`.toLowerCase().includes(q))
          && (!params.category || style.category === params.category)
          && (!params.context || style.context === params.context)).map(styleItem)
      }
      if (kind === 'design-system') {
        return Object.entries(SYSTEM_FILES).map(([id, files]) => systemItem(id, files))
      }
      if (kind === 'template') {
        const q = (params.q ?? '').toLowerCase()
        return TEMPLATES.filter(item => !q || item.name.toLowerCase().includes(q))
      }
      return []
    },
    async detail(_source, kind: DesignResourceKind, id: string) {
      if (kind === 'style') {
        const style = STYLE_FIXTURES.find(item => item.id === id)
        if (!style) throw new Error('resource_not_found')
        return styleItem(style)
      }
      if (kind === 'design-system') {
        const files = SYSTEM_FILES[id]
        if (!files) throw new Error('resource_not_found')
        return systemItem(id, files)
      }
      const item = TEMPLATES.find(entry => entry.ref.id === id)
      if (!item) throw new Error('resource_not_found')
      return item
    },
    async download(_source, ref: DesignResourceRef) {
      const files = SYSTEM_FILES[ref.id]
      if (!files) throw new Error('resource_not_found')
      const archive = storedZip(files)
      return { bytes: archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength) as ArrayBuffer, etag: createHash('sha256').update(archive).digest('hex') }
    },
    async media(_source, ref) {
      return { url: `https://hub.example.com/api/design/catalog/previews/${ref.id}/cover.png`, expiresAt: '2030-01-01T00:00:00Z' }
    },
    async taxonomy(): Promise<DesignTaxonomy> {
      return { modes: [], categories: [], mode_categories: [], resource_categories: [] }
    },
    async mediaUrl(url) { const parsed = new URL(url); parsed.searchParams.set('token', 'fixture-token'); return { url: parsed.href, expiresAt: '2030-01-01T00:00:00Z' } },
    available: async () => ({ respub: true, monkeyai: true }),
    isTrustedUrl: async () => true,
  }
}

export function styleRef(id: string): DesignResourceRef {
  const style = STYLE_FIXTURES.find(item => item.id === id)
  if (!style) throw new Error(`unknown fixture style ${id}`)
  return styleItem(style).ref
}

export function designSystemRef(id: string): DesignResourceRef {
  const files = SYSTEM_FILES[id]
  if (!files) throw new Error(`unknown fixture design system ${id}`)
  return systemItem(id, files).ref
}

export const SYSTEM_FILE_NAMES = Object.keys(SYSTEM_FILES.apple)
export { deflateRawSync }
