/**
 * [INPUT]: 依赖可信 runtime 端点、宿主动态票据与 Fetch。
 * [OUTPUT]: 在同一目标内执行 HTTP 请求；按 Fetch 的覆盖规则取消票据等待并报告阶段。
 * [POS]: runtime 数据通道的 HTTP 接缝；每次请求重新取得短期凭据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { deviceKey, ErrorCode, type RuntimeEndpoint } from '@monkeyai/protocol'
import { host } from '@/services/host'

async function currentEndpoint(signal?: AbortSignal | null): Promise<RuntimeEndpoint | null> {
  if (!signal) return host.getRuntimeEndpoint()
  signal.throwIfAborted()
  let stop!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
  })
  // 只终止本次等待；共享票据续期仍可完成，迟到结果不能触发 HTTP 请求。
  try { return await Promise.race([host.getRuntimeEndpoint(), cancelled]) }
  finally { signal.removeEventListener('abort', stop) }
}

export async function runtimeFetch(endpoint: RuntimeEndpoint, input: RequestInfo | URL, init?: RequestInit, onEndpoint?: () => void): Promise<Response> {
  const signal = init?.signal === undefined && input instanceof Request ? input.signal : init?.signal
  const current = await currentEndpoint(signal)
  signal?.throwIfAborted()
  if (!current || current.httpBase !== endpoint.httpBase || current.connectionId !== endpoint.connectionId || (endpoint.target && (!current.target || deviceKey(current.target) !== deviceKey(endpoint.target)))) throw new Error(ErrorCode.deviceTargetChanged)
  const base = new URL(endpoint.httpBase.endsWith('/') ? endpoint.httpBase : endpoint.httpBase + '/')
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw new Error(ErrorCode.deviceTargetChanged)
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  headers.set('Authorization', `Bearer ${current.token}`)
  onEndpoint?.()
  return fetch(input, { ...init, headers, credentials: 'omit', redirect: 'error' })
}
