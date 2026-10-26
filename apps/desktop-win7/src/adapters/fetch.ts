/**
 * [INPUT]: 依赖共享原生 HTTP 适配、文件流与已安装的 Fetch/Web Streams。
 * [OUTPUT]: 提供接受 URL 或 Request 及独立 session 的宿主 fetch；保留请求体、取消、系统代理和文件 MIME。
 * [POS]: Win7 网络边界；公开品牌可禁用凭据与缓存，取消同时释放原生请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Session } from 'electron'
import { fetchNetwork } from '../../../desktop/src/platform/network'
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

export async function fetch(input: string | Request, init: RequestInit = {}, session?: Session): Promise<Response> {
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
  return fetchNetwork(input, init, session)
}
