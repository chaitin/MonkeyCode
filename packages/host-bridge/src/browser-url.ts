/**
 * [INPUT]: 依赖协议错误码、共享浏览器 URL 长度上限与标准 URL 解析。
 * [OUTPUT]: 导出 browserUrl，规范网址、补齐协议并准入由宿主复核目录的本地文件地址。
 * [POS]: 宿主浏览器导航与弹窗共用的地址边界；允许空白页作为初始页面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode } from '@monkeyai/protocol'
import { BROWSER_URL_LIMIT, browserOrigin } from '@monkeyai/protocol/browser'

export function browserUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > BROWSER_URL_LIMIT) throw new Error(ErrorCode.invalidBrowserUrl)
  const text = value.trim()
  if (!text || text === 'about:blank') return 'about:blank'
  if (/^[\\/]/.test(text)) throw new Error(ErrorCode.invalidBrowserUrl)
  const hostPort = /^[\w.-]+:\d+(?:\/|$)/.test(text) || /^\[[\da-f:]+\](?::\d+)?(?:\/|$)/i.test(text)
  const hasScheme = /^[a-z][\w+.-]*:/i.test(text) && !hostPort
  const local = /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[\da-f:]+\])(?::\d+)?(?:\/|$)/i.test(text)
  let url: URL
  try {
    url = new URL(hasScheme ? text : `${local ? 'http' : 'https'}://${text}`)
  } catch {
    throw new Error(ErrorCode.invalidBrowserUrl)
  }
  if (url.protocol === 'file:') {
    try { browserOrigin(url.href, true); return url.href } catch { throw new Error(ErrorCode.invalidBrowserUrl) }
  }
  if (url.href.length > BROWSER_URL_LIMIT || url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(ErrorCode.invalidBrowserUrl)
  return url.href
}
