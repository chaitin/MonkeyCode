/**
 * [INPUT]: 接收服务器根地址与宿主提供的 HTTP 请求函数。
 * [OUTPUT]: 提供 Branding、默认品牌及公开品牌接口读取函数。
 * [POS]: 宿主桥的无凭据请求边界；禁用 HTTP 缓存，错误响应立即取消。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode } from '@monkeyai/protocol'

export interface Branding {
  productName: string
  workspaceName: string
}

export const DEFAULT_BRANDING: Readonly<Branding> = { productName: 'MonkeyAI', workspaceName: '' }
const TIMEOUT_MS = 5_000
const MAX_BYTES = 64 * 1024

/** 登录前可读取；旧服务器、断网或无效响应返回 null，由调用方保留同服务器的缓存。 */
export async function readServerBranding(serverUrl: string, fetchImpl: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<Branding | null> {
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
    if (!response.ok) {
      await response.body?.cancel()
      return null
    }
    if (!response.body) return null
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let body = ''
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BYTES) {
        await reader.cancel()
        return null
      }
      body += decoder.decode(value, { stream: true })
    }
    const value: unknown = JSON.parse(body + decoder.decode())
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const { product_name, workspace_name } = value as Record<string, unknown>
    if (typeof product_name !== 'string' || typeof workspace_name !== 'string') return null
    return {
      productName: product_name.trim() || DEFAULT_BRANDING.productName,
      workspaceName: workspace_name.trim(),
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
