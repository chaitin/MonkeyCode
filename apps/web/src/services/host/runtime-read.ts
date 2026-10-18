/**
 * [INPUT]: 依赖可信 HTTP 请求、连接取消信号、正文预算和设备身份。
 * [OUTPUT]: 读取有界 JSON 正文，保留 RPC 错误，验证响应设备和当前连接。
 * [POS]: 数据通道读取与写入应答的共用机制；领域校验和重试决策归调用方。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { deviceKey, ErrorCode, parseDeviceIdentity, type RuntimeEndpoint } from '@monkeyai/protocol'
import { runtimeFetch } from './runtime-fetch'

export const RUNTIME_READ_MAX_BYTES = 256 * 1024 * 1024
const READ_TIMEOUT_MS = 120_000
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
interface Options { signal: AbortSignal; maxBytes: number; timeoutMs?: number; check(): void; failed: ErrorCode; tooLarge: ErrorCode }

export async function readRuntimeResult(endpoint: RuntimeEndpoint, route: string, body: unknown, options: Options): Promise<unknown> {
  options.check()
  const base = endpoint.httpBase, url = new URL(route, base.endsWith('/') ? base : base + '/')
  const abort = new AbortController(), stop = () => abort.abort()
  options.signal.addEventListener('abort', stop, { once: true })
  if (options.signal.aborted) stop()
  const timer = setTimeout(stop, options.timeoutMs ?? READ_TIMEOUT_MS)
  try {
    const response = await runtimeFetch(endpoint, url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: abort.signal })
    options.check()
    if (!response.body) throw new Error(options.failed)
    const reader = response.body.getReader(), decoder = new TextDecoder(), chunks: string[] = []
    let size = 0
    try {
      for (;;) {
        const part = await reader.read()
        options.check()
        if (part.done) break
        size += part.value.byteLength
        if (size > options.maxBytes) throw new Error(options.tooLarge)
        chunks.push(decoder.decode(part.value, { stream: true }))
      }
      chunks.push(decoder.decode())
    } finally { await reader.cancel().catch(() => {}) }
    let result: unknown
    try { result = JSON.parse(chunks.join('')) } catch { throw new Error(options.failed) }
    if (!response.ok || object(result) && result.error) {
      const error = object(result) && object(result.error) ? result.error : {}
      const reason = typeof error.message === 'string' ? error.message : typeof error.code === 'string' ? error.code : options.failed
      throw Object.assign(new Error(reason), { code: error.code, data: error.data })
    }
    if (!object(result) || !endpoint.target || deviceKey(parseDeviceIdentity(result.target)) !== deviceKey(endpoint.target)) throw new Error(ErrorCode.deviceTargetChanged)
    options.check()
    return result.result
  } finally {
    clearTimeout(timer)
    options.signal.removeEventListener('abort', stop)
    abort.abort()
  }
}
