import { ErrorCode } from '@monkeyai/protocol'

export function browserUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 8192) throw new Error(ErrorCode.invalidBrowserUrl)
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
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(ErrorCode.invalidBrowserUrl)
  return url.href
}
