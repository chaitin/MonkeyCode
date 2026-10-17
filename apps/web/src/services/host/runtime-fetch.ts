/**
 * [INPUT]: 依赖可信 runtime 端点、宿主动态票据与 Fetch。
 * [OUTPUT]: 在同一目标内执行 HTTP 请求，不携带 Cookie 或跟随重定向。
 * [POS]: runtime 数据通道的 HTTP 接缝；每次请求重新取得短期凭据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { deviceKey, ErrorCode, type RuntimeEndpoint } from '@monkeyai/protocol'
import { host } from '@/services/host'

export async function runtimeFetch(endpoint: RuntimeEndpoint, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const current = await host.getRuntimeEndpoint()
  if (!current || current.httpBase !== endpoint.httpBase || current.connectionId !== endpoint.connectionId || (endpoint.target && (!current.target || deviceKey(current.target) !== deviceKey(endpoint.target)))) throw new Error(ErrorCode.deviceTargetChanged)
  const base = new URL(endpoint.httpBase.endsWith('/') ? endpoint.httpBase : endpoint.httpBase + '/')
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw new Error(ErrorCode.deviceTargetChanged)
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  headers.set('Authorization', `Bearer ${current.token}`)
  return fetch(input, { ...init, headers, credentials: 'omit', redirect: 'error' })
}
