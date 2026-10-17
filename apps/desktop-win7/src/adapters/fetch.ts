/**
 * [INPUT]: 依赖 Electron 22 网络栈、文件流与已安装的 Fetch/Web Streams。
 * [OUTPUT]: 提供接受 URL 或 Request 的宿主 fetch；保留请求体、取消、系统代理和文件 MIME。
 * [POS]: Win7 网络边界；公开品牌可禁用凭据与缓存，取消同时释放原生请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { net } from 'electron'
import { open } from 'node:fs/promises'
import { extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readableToWeb } from '../compat/streams'

const mime: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.txt': 'text/plain',
}
const aborted = (signal?: AbortSignal | null) => signal?.reason ?? Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })

export async function fetch(input: string | Request, init: RequestInit = {}): Promise<Response> {
  if (typeof input !== 'string') init = { method: input.method, signal: input.signal, ...init }
  if (init.signal?.aborted) throw aborted(init.signal)
  const url = new URL(typeof input === 'string' ? input : input.url)
  if (url.protocol === 'file:') {
    if (init.method && !['GET', 'HEAD'].includes(init.method.toUpperCase())) throw new TypeError('Unsupported file request method')
    const file = fileURLToPath(url)
    // 在返回成功响应前确认文件已打开，资源重试才能捕获共享盘的临时读取故障。
    const handle = await open(file, 'r')
    if (init.signal?.aborted) { await handle.close(); throw aborted(init.signal) }
    const headers = { 'Content-Type': mime[extname(file).toLowerCase()] ?? 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' }
    if (init.method?.toUpperCase() === 'HEAD') { await handle.close(); return new Response(null, { headers }) }
    const stream = handle.createReadStream()
    const cancel = () => stream.destroy(aborted(init.signal))
    init.signal?.addEventListener('abort', cancel, { once: true })
    stream.once('close', () => init.signal?.removeEventListener('abort', cancel))
    return new Response(readableToWeb(stream) as unknown as ReadableStream<Uint8Array>, { headers })
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new TypeError('Unsupported fetch protocol')
  const request = new Request(input, init)
  return new Promise((resolve, reject) => {
    const native = net.request({ url: request.url, method: request.method, credentials: request.credentials === 'include' ? 'include' : 'omit', redirect: request.redirect })
    let replied = false, finished = false, redirected = false
    let finalUrl = request.url
    let body: ReadableStreamDefaultController<Uint8Array> | undefined
    const cleanup = () => init.signal?.removeEventListener('abort', cancel)
    const fail = (error: Error) => {
      if (finished) return
      finished = true
      cleanup()
      if (replied) body?.error(error)
      else reject(error)
    }
    const cancel = () => { fail(aborted(init.signal)); native.abort() }
    init.signal?.addEventListener('abort', cancel, { once: true })
    native.on('error', fail)
    native.on('abort', () => fail(aborted(init.signal)))
    native.on('redirect', (status, _method, target, headers) => {
      if (request.redirect !== 'manual') { finalUrl = target; redirected = true; return }
      const responseHeaders = new Headers()
      for (const [name, values] of Object.entries(headers)) for (const value of Array.isArray(values) ? values : [values]) responseHeaders.append(name, value)
      responseHeaders.set('location', target)
      replied = finished = true
      cleanup()
      resolve(new Response(null, { status, headers: responseHeaders }))
      native.abort()
    })
    native.on('response', incoming => {
      const headers = new Headers()
      for (const [name, values] of Object.entries(incoming.headers)) for (const value of Array.isArray(values) ? values : [values]) headers.append(name, value)
      const empty = request.method === 'HEAD' || [204, 205, 304].includes(incoming.statusCode)
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          body = controller
          incoming.once('end', () => { if (!finished) { finished = true; cleanup(); controller.close() } })
          incoming.once('error', fail)
          incoming.once('aborted', () => fail(new Error('Response aborted')))
          incoming.on('data', chunk => { if (!finished) controller.enqueue(new Uint8Array(chunk)) })
        },
        cancel() { finished = true; cleanup(); native.abort() },
      })
      replied = true
      const response = new Response(empty ? null : stream, { status: incoming.statusCode, statusText: incoming.statusMessage, headers })
      Object.defineProperties(response, { url: { value: finalUrl }, redirected: { value: redirected } })
      resolve(response)
    })
    for (const [name, value] of request.headers) native.setHeader(name, value)
    if (request.cache === 'no-store' || request.cache === 'reload' || request.cache === 'no-cache') {
      native.setHeader('Cache-Control', 'no-cache, no-store')
      native.setHeader('Pragma', 'no-cache')
    }
    void (async () => {
      if (request.body) {
        const reader = request.body.getReader()
        try {
          for (;;) {
            const { value, done } = await reader.read()
            if (done || finished) break
            native.write(Buffer.from(value))
          }
        } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
      }
      if (!finished) native.end()
    })().catch(error => { fail(error); native.abort() })
  })
}
