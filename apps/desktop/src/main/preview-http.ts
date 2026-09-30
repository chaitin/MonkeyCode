import { randomBytes } from 'node:crypto'
import { createReadStream, lstatSync, realpathSync, type Stats } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, relative, resolve, sep } from 'node:path'
import { ErrorCode } from '@monkeyai/protocol'

const MAX_PAGES = 64
const MAX_ASSET_BYTES = 64 * 1024 * 1024
const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob: https:; font-src data:; media-src data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"
const ASSET_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
}

/** 只在本机回环地址发布已读出的 HTML，供内置浏览器交互预览。 */
export class PreviewHttp {
  private server?: Server
  private port = 0
  private readonly tokens = new Map<string, string>()
  private readonly roots = new Map<string, string>()
  private readonly pages = new Map<string, string>()

  async publish(scopeKey: string, path: string, content: string, cwd?: string): Promise<string> {
    const safe = safePath(path)
    if (!safe || Buffer.byteLength(content, 'utf8') > 2 * 1024 * 1024) throw new Error(ErrorCode.invalidHtmlPreview)
    await this.ensure()
    let token = this.tokens.get(scopeKey)
    if (!token) {
      token = randomBytes(16).toString('hex')
      this.tokens.set(scopeKey, token)
    }
    if (cwd) this.roots.set(token, cwd)
    const key = `${token}/${safe}`
    this.pages.delete(key)
    this.pages.set(key, presentPublishedMedia(content))
    while (this.pages.size > MAX_PAGES) {
      const oldest = this.pages.keys().next().value
      if (!oldest) break
      this.pages.delete(oldest)
    }
    return `http://127.0.0.1:${this.port}/${key}`
  }

  close(): Promise<void> {
    const server = this.server
    this.server = undefined
    this.port = 0
    this.pages.clear()
    this.roots.clear()
    if (!server) return Promise.resolve()
    return new Promise(resolve => server.close(() => resolve()))
  }

  private ensure(): Promise<void> {
    if (this.server && this.port) return Promise.resolve()
    return new Promise((resolveReady, reject) => {
      const server = createServer((request, response) => {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
          response.end('Preview unavailable')
          return
        }
        const key = request.url?.split('?')[0]?.replace(/^\/+/, '') ?? ''
        const content = this.pages.get(key)
        if (content !== undefined) {
          response.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': POLICY,
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
          })
          response.end(request.method === 'HEAD' ? undefined : content)
          return
        }
        const asset = this.asset(key)
        if (!asset) {
          response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
          response.end('Preview unavailable')
          return
        }
        sendAsset(request, response, asset.path, asset.stat, asset.type)
      })
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (!address || typeof address === 'string') {
          reject(new Error(ErrorCode.previewHttpUnavailable))
          return
        }
        this.server = server
        this.port = address.port
        resolveReady()
      })
    })
  }

  private asset(key: string): { path: string; stat: Stats; type: string } | undefined {
    const slash = key.indexOf('/')
    if (slash <= 0) return
    const cwd = this.roots.get(key.slice(0, slash))
    const rel = safePath(key.slice(slash + 1))
    if (!cwd || !rel) return
    const type = ASSET_TYPES[extname(rel).toLowerCase()]
    if (!type) return
    const target = resolve(cwd, ...rel.split('/'))
    let root: string
    let real: string
    let stat: Stats
    try {
      stat = lstatSync(target)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_ASSET_BYTES) return
      root = realpathSync(cwd)
      real = realpathSync(target)
    } catch {
      return
    }
    const fromRoot = relative(root, real)
    if (!fromRoot || fromRoot.startsWith('..') || fromRoot.includes(`..${sep}`)) return
    return { path: real, stat, type }
  }
}

function sendAsset(request: IncomingMessage, response: ServerResponse, path: string, stat: Stats, type: string): void {
  const common = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
  const range = request.headers.range
  if (range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range)
    const start = match ? Number(match[1]) : NaN
    const end = match && match[2] ? Number(match[2]) : stat.size - 1
    if (!match || !Number.isInteger(start) || !Number.isInteger(end) || start > end || start >= stat.size || end >= stat.size) {
      response.writeHead(416, { ...common, 'Content-Range': `bytes */${stat.size}` })
      response.end()
      return
    }
    response.writeHead(206, { ...common, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 })
    if (request.method === 'HEAD') { response.end(); return }
    createReadStream(path, { start, end }).pipe(response)
    return
  }
  response.writeHead(200, { ...common, 'Content-Length': stat.size })
  if (request.method === 'HEAD') { response.end(); return }
  createReadStream(path).pipe(response)
}

function safePath(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  if (!parts.length || parts.some(part => part === '.' || part === '..')) return ''
  return parts.join('/')
}

/** 模板主视觉经常是装饰视频。预览不能把它画成带播放条的播放器。 */
export function presentPublishedMedia(content: string): string {
  if (!/<video\b/i.test(content)) return content
  const rewritten = content.replace(/<video\b([^>]*)>/gi, (_match, attrs: string) => `<video${attrs.replace(/\scontrols(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/gi, '')}>`)
  if (rewritten.includes('data-prototype-media')) return rewritten
  const patch = `<style data-prototype-media>video::-webkit-media-controls,video::-webkit-media-controls-enclosure,video::-webkit-media-controls-start-playback-button{display:none!important}</style>`
  return /<head[\s>]/i.test(rewritten) ? rewritten.replace(/<head([^>]*)>/i, `<head$1>${patch}`) : patch + rewritten
}
