import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream, lstatSync, realpathSync, type Stats } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'

// /files/<grant>/<path>（docs/RUNTIME-ARCHITECTURE.md 第 3 节）：会话工作区内的文件，以及界面发布的 HTML 页面。
// 这些地址要放进 <img>、内置浏览器或预览窗口，带不了请求头，所以授权在路径里：grant 是"会话 ID.过期时间.签名"，
// 签名用本进程启动时生成的密钥，runtime 重启后旧地址全部失效。授权放在路径前缀里，页面里的相对路径也就带着它。
// 主 token 从不出现在 URL 里；文件限制在会话工作区内（realpath），只认已知的媒体与网页类型，单个文件 64 MiB 以内。

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000
const MAX_TTL_MS = 24 * 60 * 60 * 1000
const MAX_FILE_BYTES = 64 * 1024 * 1024
const MAX_PAGE_BYTES = 2 * 1024 * 1024
const MAX_PAGES = 64
const SESSION = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/
/** 网页能跑脚本，但不能联网、提交表单或嵌入别的页面：它和 runtime 的 API 同源 */
const HTML_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; media-src 'self' data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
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
  '.pdf': 'application/pdf',
}

export class WorkspaceFiles {
  private readonly secret = randomBytes(32)
  private readonly pages = new Map<string, string>()
  private readonly cwdOf: (sessionId: string) => string | undefined

  constructor(cwdOf: (sessionId: string) => string | undefined) {
    this.cwdOf = cwdOf
  }

  /** 会话工作区内一个文件的地址（不含 httpBase），ttl 默认 12 小时、最长 24 小时 */
  link(sessionId: string, path: string, ttlMs = DEFAULT_TTL_MS): string {
    const parts = segments(path)
    if (!SESSION.test(sessionId) || !parts) throw new Error('invalid_workspace_path')
    const expires = Math.floor((Date.now() + Math.min(Math.max(ttlMs, 1000), MAX_TTL_MS)) / 1000)
    return `/files/${sessionId}.${expires}.${this.sign(sessionId, expires)}/${parts.map(encodeURIComponent).join('/')}`
  }

  /** 把一页 HTML 挂到会话下的这个路径上，返回它的地址；同目录的资源仍从工作区读 */
  publish(sessionId: string, path: string, content: string): string {
    const parts = segments(path)
    if (!parts || Buffer.byteLength(content, 'utf8') > MAX_PAGE_BYTES) throw new Error('invalid_html_preview')
    const key = sessionId + '\0' + parts.join('/')
    this.pages.delete(key)
    this.pages.set(key, presentPublishedMedia(content))
    while (this.pages.size > MAX_PAGES) this.pages.delete(this.pages.keys().next().value!)
    return this.link(sessionId, parts.join('/'))
  }

  /** 会话删除：它发布过的页面一并丢掉 */
  forget(sessionId: string): void {
    for (const key of this.pages.keys()) if (key.startsWith(sessionId + '\0')) this.pages.delete(key)
  }

  /** 处理 /files/<grant>/<path> */
  serve(request: IncomingMessage, response: ServerResponse, grant: string, rawPath: string): void {
    if (request.method !== 'GET' && request.method !== 'HEAD') return plain(response, 405, 'Method not allowed')
    const sessionId = this.verify(grant)
    if (!sessionId) return plain(response, 403, 'Link expired')
    let parts: string[] | null
    try { parts = segments(rawPath.split('/').map(decodeURIComponent).join('/')) } catch { parts = null }
    if (!parts) return plain(response, 404, 'Not found')
    const page = this.pages.get(sessionId + '\0' + parts.join('/'))
    if (page !== undefined) {
      response.writeHead(200, { 'content-type': TYPES['.html'], 'content-security-policy': HTML_POLICY, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' })
      return void response.end(request.method === 'HEAD' ? undefined : page)
    }
    const cwd = this.cwdOf(sessionId)
    const type = TYPES[extname(parts.at(-1)!).toLowerCase()]
    if (!cwd || !isAbsolute(cwd) || !type) return plain(response, 404, 'Not found')
    let real: string, stat: Stats
    try {
      const target = resolve(cwd, ...parts)
      stat = lstatSync(target)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) return plain(response, 404, 'Not found')
      real = realpathSync(target)
      const fromRoot = relative(realpathSync(cwd), real)
      if (!fromRoot || fromRoot === '..' || fromRoot.startsWith('..' + sep) || isAbsolute(fromRoot)) return plain(response, 404, 'Not found')
    } catch {
      return plain(response, 404, 'Not found')
    }
    sendFile(request, response, real, stat, type)
  }

  private sign(sessionId: string, expires: number): string {
    return createHmac('sha256', this.secret).update(`${sessionId}\n${expires}`).digest('base64url').slice(0, 32)
  }

  private verify(grant: string): string | undefined {
    const [sessionId, expiresText, signature] = grant.split('.')
    const expires = Number(expiresText)
    if (!sessionId || !SESSION.test(sessionId) || !Number.isSafeInteger(expires) || expires * 1000 < Date.now() || typeof signature !== 'string') return
    const expected = Buffer.from(this.sign(sessionId, expires))
    const presented = Buffer.from(signature)
    return presented.length === expected.length && timingSafeEqual(presented, expected) ? sessionId : undefined
  }
}

function segments(path: string): string[] | null {
  if (typeof path !== 'string' || path.length > 4096 || path.includes('\0')) return null
  const parts = path.split(/[\\/]+/).filter(Boolean)
  if (!parts.length || parts.some(part => part === '.' || part === '..')) return null
  return parts
}

function plain(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  response.end(text)
}

function sendFile(request: IncomingMessage, response: ServerResponse, path: string, stat: Stats, type: string): void {
  const common: Record<string, string | number> = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
  if (type.startsWith('text/html')) Object.assign(common, { 'content-security-policy': HTML_POLICY, 'referrer-policy': 'no-referrer' })
  const range = request.headers.range
  if (range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range)
    const start = match ? Number(match[1]) : NaN
    // 结束位置超过文件末尾按到末尾（RFC 7233 2.1），播放器常按已知长度请求最后一段
    const end = match && match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1
    if (!match || !Number.isInteger(start) || !Number.isInteger(end) || start > end || start >= stat.size) {
      response.writeHead(416, { ...common, 'content-range': `bytes */${stat.size}` })
      return void response.end()
    }
    response.writeHead(206, { ...common, 'content-range': `bytes ${start}-${end}/${stat.size}`, 'content-length': end - start + 1 })
    if (request.method === 'HEAD') return void response.end()
    createReadStream(path, { start, end }).on('error', () => response.destroy()).pipe(response)
    return
  }
  response.writeHead(200, { ...common, 'content-length': stat.size })
  if (request.method === 'HEAD') return void response.end()
  createReadStream(path).on('error', () => response.destroy()).pipe(response)
}

/** 模板主视觉经常是装饰视频：预览不能把它画成带播放条的播放器 */
export function presentPublishedMedia(content: string): string {
  if (!/<video\b/i.test(content)) return content
  const rewritten = content.replace(/<video\b([^>]*)>/gi, (_match, attrs: string) => `<video${attrs.replace(/\scontrols(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/gi, '')}>`)
  if (rewritten.includes('data-prototype-media')) return rewritten
  const patch = `<style data-prototype-media>video::-webkit-media-controls,video::-webkit-media-controls-enclosure,video::-webkit-media-controls-start-playback-button{display:none!important}</style>`
  return /<head[\s>]/i.test(rewritten) ? rewritten.replace(/<head([^>]*)>/i, `<head$1>${patch}`) : patch + rewritten
}
