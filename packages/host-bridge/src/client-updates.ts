/**
 * [INPUT]: 接收当前登录服务器地址与宿主 HTTP 请求函数。
 * [OUTPUT]: 无凭据读取公开 branding 的 client_updates；网络或旧服务端返回 unavailable/absent。
 * [POS]: 桌面宿主更新源发现边界；只读取协议字段，不碰 Logo、登录态或缓存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { parseClientUpdates, type ClientUpdatesField } from '@monkeyai/protocol/client-updates'
import { ErrorCode, errorCode } from '@monkeyai/protocol'

export type ServerClientUpdates = ClientUpdatesField | { state: 'unavailable' }

const TIMEOUT_MS = 5_000
const MAX_BYTES = 64 * 1024

async function readBody(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  if (!response.ok || Number(response.headers.get('Content-Length')) > maxBytes) {
    await response.body?.cancel()
    return null
  }
  if (!response.body) return null
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body
}

/** 登录后读取当前服务端的更新源；品牌接口不可用不等同于 offline 配置缺组件。 */
export async function readServerClientUpdates(
  serverUrl: string,
  fetchImpl: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<ServerClientUpdates> {
  let url: URL
  try {
    url = new URL(serverUrl)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error()
  } catch {
    throw new Error(ErrorCode.invalidServer)
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/api/auth/v1/branding`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetchImpl(url.href, {
      method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store',
      headers: { Accept: 'application/json' }, signal: controller.signal,
    })
    const body = await readBody(response, MAX_BYTES)
    if (!body) return { state: 'unavailable' }
    let value: unknown
    try {
      value = JSON.parse(new TextDecoder().decode(body))
    } catch {
      return { state: 'unavailable' }
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { state: 'unavailable' }
    return parseClientUpdates((value as Record<string, unknown>).client_updates)
  } catch (error) {
    if (errorCode(error) === ErrorCode.certificateUntrusted) throw error
    return { state: 'unavailable' }
  } finally {
    clearTimeout(timer)
  }
}
