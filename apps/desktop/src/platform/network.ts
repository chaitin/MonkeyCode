/**
 * [INPUT]: 依赖 Electron net.request、指定网络分区与已安装的 Fetch/Web Streams。
 * [OUTPUT]: 提供原生 HTTP fetch，保留正文、取消、手动跳转与按消费速度暂停的响应流。
 * [POS]: 两代平台共用的网络适配；现代 net.fetch 无法返回手动跳转响应时也使用此入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { net, type Session } from 'electron'

const aborted = (signal?: AbortSignal | null) => signal?.reason ?? Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })

export async function fetchNetwork(input: string | Request, init: RequestInit = {}, session?: Session): Promise<Response> {
  if (typeof input !== 'string') init = { method: input.method, signal: input.signal, ...init }
  if (init.signal?.aborted) throw aborted(init.signal)
  const url = new URL(typeof input === 'string' ? input : input.url)
  if (!['http:', 'https:'].includes(url.protocol)) throw new TypeError('Unsupported fetch protocol')
  const request = new Request(input, init)
  return new Promise((resolve, reject) => {
    const native = net.request({ url: request.url, method: request.method, credentials: request.credentials === 'include' ? 'include' : 'omit', redirect: request.redirect, ...(session ? { session } : {}) })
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
      // Electron 22 的类型未声明继承自 Readable 的暂停/恢复方法。
      const readable = incoming as typeof incoming & NodeJS.ReadableStream
      const headers = new Headers()
      for (const [name, values] of Object.entries(incoming.headers)) for (const value of Array.isArray(values) ? values : [values]) headers.append(name, value)
      const empty = request.method === 'HEAD' || [204, 205, 304].includes(incoming.statusCode)
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          body = controller
          incoming.once('end', () => { if (!finished) { finished = true; cleanup(); controller.close() } })
          incoming.once('error', fail)
          incoming.once('aborted', () => fail(new Error('Response aborted')))
          incoming.on('data', chunk => {
            if (finished) return
            controller.enqueue(new Uint8Array(chunk))
            if ((controller.desiredSize ?? 0) <= 0) readable.pause()
          })
        },
        pull() { if (!finished) readable.resume() },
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
