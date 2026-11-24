/**
 * [INPUT]: 依赖可信 HTTP 请求、连接取消信号、正文预算和设备身份。
 * [OUTPUT]: 读取有界 JSON；远程会话只读请求在同一期限内最多重试一次，写入只发送一次。
 * [POS]: 数据通道的正文和传输恢复边界；保留取消和 RPC 原因，普通结果另校验设备。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { deviceKey, ErrorCode, parseDeviceIdentity, type RuntimeEndpoint } from '@monkeyai/protocol'
import { runtimeFetch } from './runtime-fetch'

export const RUNTIME_READ_MAX_BYTES = 256 * 1024 * 1024
const READ_TIMEOUT_MS = 120_000
const SESSION_READ_RETRY_MS = 500
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
export interface RuntimeReadProgress { stage: 'endpoint' | 'headers' | 'body' | 'parse'; bytes: number; status?: number }
interface Options { signal: AbortSignal; maxBytes: number; timeoutMs?: number; check(): void; failed: ErrorCode; tooLarge: ErrorCode; progress?(value: RuntimeReadProgress): void }

function waitForDataChannel(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve() }
    const timer = setTimeout(finish, SESSION_READ_RETRY_MS)
    signal.addEventListener('abort', finish, { once: true })
    if (signal.aborted) finish()
  })
}

export async function readRuntimeJSON(endpoint: RuntimeEndpoint, route: string, body: unknown, options: Options): Promise<unknown> {
  options.check()
  const base = endpoint.httpBase, url = new URL(route, base.endsWith('/') ? base : base + '/')
  const payload = JSON.stringify(body)
  const abort = new AbortController(), stop = () => abort.abort(options.signal.reason)
  options.signal.addEventListener('abort', stop, { once: true })
  if (options.signal.aborted) stop()
  const timer = setTimeout(() => abort.abort(new DOMException(options.failed, 'TimeoutError')), options.timeoutMs ?? READ_TIMEOUT_MS)
  const sessionRead = route === 'read/session' && endpoint.target?.transport === 'relay'
  let receiving = false, receivedBytes = 0, status = 0
  const read = async () => {
    receiving = false
    receivedBytes = 0
    status = 0
    options.check()
    options.progress?.({ stage: 'endpoint', bytes: 0 })
    const response = await runtimeFetch(endpoint, url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, signal: abort.signal }, () => {
      receiving = true
      options.progress?.({ stage: 'headers', bytes: 0 })
    })
    status = response.status
    options.check()
    options.progress?.({ stage: 'body', bytes: 0, status: response.status })
    if (!response.body) throw new Error(options.failed)
    const reader = response.body.getReader(), decoder = new TextDecoder(), chunks: string[] = []
    try {
      for (;;) {
        const part = await reader.read()
        options.check()
        if (part.done) break
        receivedBytes += part.value.byteLength
        options.progress?.({ stage: 'body', bytes: receivedBytes, status })
        if (receivedBytes > options.maxBytes) throw new Error(options.tooLarge)
        chunks.push(decoder.decode(part.value, { stream: true }))
      }
      chunks.push(decoder.decode())
    } finally { await reader.cancel().catch(() => {}) }
    receiving = false
    options.progress?.({ stage: 'parse', bytes: receivedBytes, status })
    let result: unknown
    try { result = JSON.parse(chunks.join('')) } catch { throw new Error(options.failed) }
    if (!response.ok || object(result) && result.error) {
      const error = object(result) && object(result.error) ? result.error : {}
      const reason = typeof error.message === 'string' ? error.message : typeof error.code === 'string' ? error.code : options.failed
      throw Object.assign(new Error(reason), { code: error.code, data: error.data })
    }
    options.check()
    return result
  }
  try {
    try {
      return await read()
    } catch (error) {
      const offline = status === 503 && object(error) && error.code === ErrorCode.deviceOffline
      const interrupted = receiving && receivedBytes === 0 && (status === 0 || status < 300) && error instanceof TypeError
      if (!sessionRead || abort.signal.aborted || !(offline || interrupted)) throw error
    }
    await waitForDataChannel(abort.signal)
    abort.signal.throwIfAborted()
    return await read()
  } catch (error) {
    // Chromium 的正文流会把超时改成 AbortError；以本次取消信号保留真实原因。
    if (abort.signal.aborted && error instanceof Error && (error.name === 'AbortError' || error instanceof TypeError)) throw abort.signal.reason
    if (sessionRead && receiving && error instanceof TypeError) throw new TypeError(ErrorCode.remoteAccessUnavailable, { cause: error })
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
