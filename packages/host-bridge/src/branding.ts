/**
 * [INPUT]: 接收服务器根地址与宿主提供的 HTTP 请求函数。
 * [OUTPUT]: 提供 Branding、按语言的默认品牌及公开品牌接口读取函数；透传宿主识别的证书错误码。
 * [POS]: 宿主桥的无凭据请求边界；禁用 HTTP 缓存，错误响应立即取消；产品名留空原样返回，由界面按语言兜底。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode, errorCode } from '@monkeyai/protocol'

export interface Branding {
  /** 服务器没有定制时为空串，界面按语言换成 defaultBranding 的名字 */
  productName: string
  /** 当前部署的团队名称，空串表示未指定；字段名沿用服务端的 workspace_name */
  workspaceName: string
}

export const DEFAULT_BRANDING: Readonly<Branding> = { productName: 'MonkeyAI', workspaceName: '' }
// 中文界面的产品名；对象按语言只建一份，zustand 选择器拿到稳定引用才不会反复渲染
const DEFAULT_BRANDING_ZH: Readonly<Branding> = { productName: '百智办公', workspaceName: '' }

/** 服务器没有品牌时的默认值：中文（zh 开头的任何语言标签）用「百智办公」，其余用 MonkeyAI */
export function defaultBranding(locale: string): Readonly<Branding> {
  return locale.toLowerCase().startsWith('zh') ? DEFAULT_BRANDING_ZH : DEFAULT_BRANDING
}
const TIMEOUT_MS = 5_000
const MAX_BYTES = 64 * 1024

/** 登录前可读取；证书错误码交给登录页，旧服务器、断网或无效响应返回 null。 */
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
      productName: product_name.trim(),
      workspaceName: workspace_name.trim(),
    }
  } catch (error) {
    if (errorCode(error) === ErrorCode.certificateUntrusted) throw error
    return null
  } finally {
    clearTimeout(timer)
  }
}
