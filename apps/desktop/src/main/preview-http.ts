import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'

const MAX_PAGES = 64
const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"

/** 只在本机回环地址发布已读出的 HTML，供内置浏览器交互预览。 */
export class PreviewHttp {
  private server?: Server
  private port = 0
  private readonly tokens = new Map<string, string>()
  private readonly pages = new Map<string, string>()

  async publish(scopeKey: string, path: string, content: string): Promise<string> {
    const safe = safePath(path)
    if (!safe || Buffer.byteLength(content, 'utf8') > 2 * 1024 * 1024) throw new Error('invalid_html_preview')
    await this.ensure()
    let token = this.tokens.get(scopeKey)
    if (!token) {
      token = randomBytes(16).toString('hex')
      this.tokens.set(scopeKey, token)
    }
    const key = `${token}/${safe}`
    this.pages.delete(key)
    this.pages.set(key, content)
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
    if (!server) return Promise.resolve()
    return new Promise(resolve => server.close(() => resolve()))
  }

  private ensure(): Promise<void> {
    if (this.server && this.port) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const server = createServer((request, response) => {
        const key = request.url?.split('?')[0]?.replace(/^\/+/, '') ?? ''
        const content = request.method === 'GET' ? this.pages.get(key) : undefined
        if (content === undefined) {
          response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
          response.end('Preview unavailable')
          return
        }
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': POLICY,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
        })
        response.end(content)
      })
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (!address || typeof address === 'string') {
          reject(new Error('preview_http_unavailable'))
          return
        }
        this.server = server
        this.port = address.port
        resolve()
      })
    })
  }
}

function safePath(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  if (!parts.length || parts.some(part => part === '.' || part === '..')) return ''
  return parts.join('/')
}
