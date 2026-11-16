/**
 * [INPUT]: 依赖可信 HTTP 请求、连接取消信号、正文预算和设备身份。
 * [OUTPUT]: 读取有界 JSON，保留 RPC 错误与取消原因；普通结果封装另校验设备，MCP 由调用方校验。
 * [POS]: 数据通道读取与写入应答的共用机制；领域校验和重试决策归调用方。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { deviceKey, ErrorCode, parseDeviceIdentity, type RuntimeEndpoint } from '@monkeyai/protocol'
import { runtimeFetch } from './runtime-fetch'

export const RUNTIME_READ_MAX_BYTES = 256 * 1024 * 1024
const READ_TIMEOUT_MS = 120_000
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
export interface RuntimeReadProgress { stage: 'endpoint' | 'headers' | 'body' | 'parse'; bytes: number; status?: number }
interface Options { signal: AbortSignal; maxBytes: number; timeoutMs?: number; check(): void; failed: ErrorCode; tooLarge: ErrorCode; progress?(value: RuntimeReadProgress): void }

export async function readRuntimeJSON(endpoint: RuntimeEndpoint, route: string, body: unknown, options: Options): Promise<unknown> {
  options.check()
  const base = endpoint.httpBase, url = new URL(route, base.endsWith('/') ? base : base + '/')
  const abort = new AbortController(), stop = () => abort.abort()
  options.signal.addEventListener('abort', stop, { once: true })
  if (options.signal.aborted) stop()
  const timer = setTimeout(() => abort.abort(new DOMException(options.failed, 'TimeoutError')), options.timeoutMs ?? READ_TIMEOUT_MS)
  try {
    options.progress?.({ stage: 'endpoint', bytes: 0 })
    const response = await runtimeFetch(endpoint, url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: abort.signal }, () => options.progress?.({ stage: 'headers', bytes: 0 }))
    options.check()
    options.progress?.({ stage: 'body', bytes: 0, status: response.status })
    if (!response.body) throw new Error(options.failed)
    const reader = response.body.getReader(), decoder = new TextDecoder(), chunks: string[] = []
    let size = 0
    try {
      for (;;) {
        const part = await reader.read()
        options.check()
        if (part.done) break
        size += part.value.byteLength
        options.progress?.({ stage: 'body', bytes: size, status: response.status })
        if (size > options.maxBytes) throw new Error(options.tooLarge)
        chunks.push(decoder.decode(part.value, { stream: true }))
      }
      chunks.push(decoder.decode())
    } finally { await reader.cancel().catch(() => {}) }
    options.progress?.({ stage: 'parse', bytes: size, status: response.status })
    let result: unknown
    try { result = JSON.parse(chunks.join('')) } catch { throw new Error(options.failed) }
    if (!response.ok || object(result) && result.error) {
      const error = object(result) && object(result.error) ? result.error : {}
      const reason = typeof error.message === 'string' ? error.message : typeof error.code === 'string' ? error.code : options.failed
      throw Object.assign(new Error(reason), { code: error.code, data: error.data })
    }
    options.check()
    return result
  } catch (error) {
    // Chromium 的正文流会把超时改成 AbortError；以本次取消信号保留真实原因。
    if (abort.signal.aborted && error instanceof Error && error.name === 'AbortError') throw abort.signal.reason
    throw error
  } finally {
    clearTimeout(timer)
    options.signal.removeEventListener('abort', stop)
    abort.abort()
  }
}

export async function readRuntimeResult(endpoint: RuntimeEndpoint, route: string, body: unknown, options: Options): Promise<unknown> {
  const result = await readRuntimeJSON(endpoint, route, body, options)
  if (!object(result) || !endpoint.target || deviceKey(parseDeviceIdentity(result.target)) !== deviceKey(endpoint.target)) throw new Error(ErrorCode.deviceTargetChanged)
  return result.result
}
