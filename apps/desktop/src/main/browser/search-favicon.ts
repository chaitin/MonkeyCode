/** 搜索期间匿名读取公网小图；不用浏览器登录态，也不把远程图片地址交给历史视图。 */
import { lookup } from 'node:dns'
import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import { BlockList, isIP } from 'node:net'
import type { LookupFunction } from 'node:net'

const byteLimit = 64 * 1024
const blocked = new BlockList()
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) blocked.addSubnet(ip, bits, 'ipv4')

export function publicIconURL(raw: string): URL | undefined {
  if (!raw || raw.length > 4096) return
  try {
    const u = new URL(raw)
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.port || !u.hostname.includes('.') || isIP(u.hostname) || !/^[a-z0-9.-]+$/i.test(u.hostname)) return
    if (/(?:^|[.])(?:localhost|local|internal|lan|home|arpa|onion)[.]?$/i.test(u.hostname)) return
    u.hash = ''
    return u
  } catch { return }
}

// 只把这次校验过的公网 IPv4 交给连接本身；不在检查后再次解析域名。
const publicLookup: LookupFunction = (host, options, done) => {
  lookup(host, { all: true, family: 4 }, (error, answers) => {
    if (error || !answers.length || answers.some(a => isIP(a.address) !== 4 || blocked.check(a.address, 'ipv4'))) {
      done(error ?? new Error('not_public'), '', 4); return
    }
    if (options.all) done(null, answers)
    else done(null, answers[0].address, 4)
  })
}

type IconBytes = { bytes: string; mime: string }
export async function loadIconBytes(url: URL, signal: AbortSignal, redirects = 1): Promise<IconBytes | undefined> {
  if (!publicIconURL(url.href) || signal.aborted) return
  return new Promise(resolve => {
    const get = url.protocol === 'https:' ? httpsGet : httpGet
    const req = get(url, { agent: false, family: 4, lookup: publicLookup, signal, headers: { Accept: 'image/*' } }, response => {
      const status = response.statusCode ?? 0
      const loc = response.headers.location
      if ([301, 302, 303, 307, 308].includes(status) && redirects && loc) {
        response.destroy()
        try {
          const next = publicIconURL(new URL(loc, url).href)
          if (next && !(url.protocol === 'https:' && next.protocol === 'http:')) { resolve(loadIconBytes(next, signal, redirects - 1)); return }
        } catch { /* 无效重定向不影响搜索。 */ }
        resolve(undefined); return
      }
      const mime = (response.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
      if (status !== 200 || Number(response.headers['content-length']) > byteLimit || (mime && !mime.startsWith('image/') && mime !== 'application/octet-stream')) {
        response.destroy(); resolve(undefined); return
      }
      let size = 0
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > byteLimit) { response.destroy(); resolve(undefined) } else chunks.push(chunk)
      })
      response.on('error', () => resolve(undefined))
      response.on('end', () => resolve(size && size <= byteLimit ? { bytes: Buffer.concat(chunks).toString('base64'), mime: mime.startsWith('image/') ? mime : 'image/x-icon' } : undefined))
    })
    req.on('error', () => resolve(undefined))
  })
}

type Candidate = { url: string; favicon?: string; faviconUrl?: string }
type GetSnapshot = (url: URL, signal: AbortSignal) => Promise<string | undefined>

export async function resolveSearchIcons(hits: Candidate[], signal: AbortSignal, getSnapshot: GetSnapshot) {
  const pending = new Map<string, Promise<string | undefined>>()
  const controller = new AbortController()
  const stop = () => controller.abort()
  const timeout = setTimeout(stop, 2000)
  signal.addEventListener('abort', stop, { once: true })
  const load = (url: URL, reserveFallbackTime = false) => {
    if (controller.signal.aborted) return
    let task = pending.get(url.href)
    if (!task) {
      const attempt = new AbortController()
      const cancel = () => attempt.abort()
      controller.signal.addEventListener('abort', cancel, { once: true })
      const timer = reserveFallbackTime ? setTimeout(cancel, 1100) : undefined
      const expired = new Promise<undefined>(resolve => attempt.signal.addEventListener('abort', () => resolve(undefined), { once: true }))
      task = Promise.race([getSnapshot(url, attempt.signal).catch(() => undefined), expired]).finally(() => {
        clearTimeout(timer)
        controller.signal.removeEventListener('abort', cancel)
      })
      pending.set(url.href, task)
    }
    return task
  }
  try {
    if (signal.aborted) return
    await Promise.all(hits.map(async hit => {
      const source = publicIconURL(hit.url)
      if (hit.favicon || !source) return
      const provided = publicIconURL(hit.faviconUrl ?? '')
      if (provided) hit.favicon = await load(provided, true)
      // 搜索引擎的中转链接不是来源站点，不能拿搜索引擎自己的图标冒充。
      const redirector = /^(?:[a-z0-9-]+[.])*(?:baidu[.]com|bing[.]com|google[.]com)$/.test(source.hostname) && ['/link', '/ck/a', '/url'].includes(source.pathname)
      if (!hit.favicon && !redirector) hit.favicon = await load(new URL('/favicon.ico', source.origin))
    }))
  } finally { clearTimeout(timeout); signal.removeEventListener('abort', stop); stop() }
}
