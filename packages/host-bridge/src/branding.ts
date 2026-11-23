/**
 * [INPUT]: 接收服务器根地址与宿主提供的 HTTP 请求函数。
 * [OUTPUT]: 提供 Branding、按语言的默认品牌及公开品牌读取；Logo 转为有界 PNG data URL，品牌查询透传证书错误码。
 * [POS]: 宿主桥的无凭据请求边界；名称与图片共用宿主传输，图片失败保留名称；产品名留空由界面按语言兜底。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode, errorCode } from '@monkeyai/protocol'

export interface Branding {
  /** 服务器没有定制时为空串，界面按语言换成 defaultBranding 的名字 */
  productName: string
  /** 当前部署的团队名称，空串表示未指定；字段名沿用服务端的 workspace_name */
  workspaceName: string
  /** 宿主读取的 PNG data URL；缺省时使用内置图标，不让界面直接请求服务端图片。 */
  logoDataUrl?: string
}

export const DEFAULT_BRANDING: Readonly<Branding> = { productName: 'MonkeyAI', workspaceName: '' }
// 中文界面的产品名；对象按语言只建一份，zustand 选择器拿到稳定引用才不会反复渲染
const DEFAULT_BRANDING_ZH: Readonly<Branding> = { productName: '百智办公', workspaceName: '' }

/**
 * 构建期的 OEM 兜底品牌；由宿主（Vite/electron-vite）的 define 注入。
 * Node 测试与浏览器版没有注入时返回 null，退回现网默认值。
 */
export interface OemFallback {
  names: Record<'zh-CN' | 'en-US', string>
  team: Record<'zh' | 'en', string>
}

declare const __MONKEYAI_OEM__: OemFallback | undefined

function oemFallback(): OemFallback | null {
  return typeof __MONKEYAI_OEM__ === 'undefined' ? null : __MONKEYAI_OEM__
}

/** 服务器没有品牌时的默认值：OEM profile 优先，其次按界面语言取现网默认值。 */
export function defaultBranding(locale: string): Readonly<Branding> {
  const oem = oemFallback()
  const zh = locale.toLowerCase().startsWith('zh')
  if (oem) {
    const short = zh ? 'zh' : 'en'
    return { productName: oem.names[zh ? 'zh-CN' : 'en-US'], workspaceName: oem.team[short] }
  }
  return zh ? DEFAULT_BRANDING_ZH : DEFAULT_BRANDING
}
const TIMEOUT_MS = 5_000
const MAX_BYTES = 64 * 1024
const MAX_LOGO_BYTES = 8 * 1024 * 1024
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]
const BASE64_CHUNK_BYTES = 32 * 1024

/** 名称与图片共用有界流读取，超限或错误状态立即释放连接。 */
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

async function readLogo(brandingUrl: URL, value: unknown, fetchImpl: (url: string, init: RequestInit) => Promise<Response>, signal: AbortSignal): Promise<string | undefined> {
  if (typeof value !== 'string' || !value.trim()) return undefined
  try {
    const advertised = new URL(value, brandingUrl)
    if (!['https:', 'http:'].includes(advertised.protocol) || advertised.username || advertised.password || advertised.hash || !advertised.pathname.endsWith('/api/auth/v1/branding/logo')) return undefined
    // 服务端返回规范公开地址；沿用本次连接的别名和部署前缀，只复用图片版本。
    const url = new URL(brandingUrl)
    url.pathname += '/logo'
    const version = advertised.searchParams.get('v')
    if (version) url.searchParams.set('v', version)
    const response = await fetchImpl(url.href, {
      method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store',
      headers: { Accept: 'image/png' }, signal,
    })
    if (response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'image/png') {
      await response.body?.cancel()
      return undefined
    }
    const body = await readBody(response, MAX_LOGO_BYTES)
    if (!body || !PNG_SIGNATURE.every((byte, index) => body[index] === byte)) return undefined
    let binary = ''
    for (let offset = 0; offset < body.length; offset += BASE64_CHUNK_BYTES) {
      binary += String.fromCharCode(...body.subarray(offset, offset + BASE64_CHUNK_BYTES))
    }
    return `data:image/png;base64,${btoa(binary)}`
  } catch {
    // 图片不可用只回退图标，不能丢掉已读取的产品名和团队名。
    return undefined
  }
}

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
    const body = await readBody(response, MAX_BYTES)
    if (!body) return null
    const value: unknown = JSON.parse(new TextDecoder().decode(body))
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const { product_name, workspace_name, logo_url } = value as Record<string, unknown>
    if (typeof product_name !== 'string' || typeof workspace_name !== 'string') return null
    const logoDataUrl = await readLogo(url, logo_url, fetchImpl, controller.signal)
    return {
      productName: product_name.trim(),
      workspaceName: workspace_name.trim(),
      ...(logoDataUrl ? { logoDataUrl } : {}),
    }
  } catch (error) {
    if (errorCode(error) === ErrorCode.certificateUntrusted) throw error
    return null
  } finally {
    clearTimeout(timer)
  }
}
