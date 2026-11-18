/**
 * [INPUT]: 依赖协议错误码、共享浏览器 URL 长度上限与标准 URL 解析。
 * [OUTPUT]: 导出 browserUrl，规范网址、补齐协议，将本机绝对路径编码为文件地址，实际目录仍由宿主复核。
 * [POS]: 宿主浏览器导航与弹窗共用的地址边界；允许空白页作为初始页面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode } from '@monkeyai/protocol'
import { BROWSER_URL_LIMIT, browserOrigin } from '@monkeyai/protocol/browser'

export function browserUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > BROWSER_URL_LIMIT) throw new Error(ErrorCode.invalidBrowserUrl)
  let text = value.trim()
  if (!text || text === 'about:blank') return 'about:blank'
  if (/^[\\/]{2}|^\\/.test(text)) throw new Error(ErrorCode.invalidBrowserUrl)
  let url: URL
  try {
    if (text.startsWith('/') || /^[a-z]:[\\/]/i.test(text)) {
      const path = text.startsWith('/') ? text : '/' + text.replaceAll('\\', '/')
      // 原始路径中的 #、? 和 % 属于文件名，不能被当成 URL 的锚点、查询或转义。
      text = 'file://' + path.split('/').map((part, index) => index === 1 && /^[a-z]:$/i.test(part) ? part : encodeURIComponent(part)).join('/')
    }
    const hostPort = /^[\w.-]+:\d+(?:\/|$)/.test(text) || /^\[[\da-f:]+\](?::\d+)?(?:\/|$)/i.test(text)
    const hasScheme = /^[a-z][\w+.-]*:/i.test(text) && !hostPort
    const local = /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[\da-f:]+\])(?::\d+)?(?:\/|$)/i.test(text)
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
