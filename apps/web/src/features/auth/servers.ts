import type { ServerConfig, ServerKind } from '@monkeyai/host-bridge'

// 官方服务与法律文本地址。私有化部署也使用官方的协议文本：协议是和厂商签的，不随服务器变。
export const OFFICIAL_SERVER_URL = 'https://monkeyai.chaitin.cn'
export const TERMS_URL = 'https://monkeyai.chaitin.cn/legal/terms'
export const PRIVACY_URL = 'https://monkeyai.chaitin.cn/legal/privacy'

export const OFFICIAL_SERVER: ServerConfig = { kind: 'official', url: OFFICIAL_SERVER_URL }

// 浏览器的 URL 解析器很宽容（"https://not a url" 也能过），主机名要自己再校验一遍
const HOSTNAME_RE = /^(?:localhost|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:]+\])$/i

/** 服务器输入框的草稿：官方地址固定，url 只在私有化时有意义，切回官方也保留用户填过的地址 */
export interface ServerDraft {
  kind: ServerKind
  url: string
}

export function draftFrom(server: ServerConfig | null | undefined): ServerDraft {
  return { kind: server?.kind ?? 'official', url: server?.kind === 'private' ? server.url : '' }
}

export interface ResolvedServer {
  /** 可以提交时是规范化后的配置，否则 null */
  server: ServerConfig | null
  /** 填了内容但不是合法地址 */
  invalid: boolean
  /** http 地址下 OAuth 令牌明文传输，只适合内网的私有化部署 */
  insecure: boolean
}

/** 校验只在这里实现一次，登录页和设置里的添加账号共用 */
export function resolveServer(draft: ServerDraft): ResolvedServer {
  if (draft.kind === 'official') return { server: OFFICIAL_SERVER, invalid: false, insecure: false }
  const url = normalizeServerUrl(draft.url)
  return {
    server: url === null ? null : { kind: 'private', url },
    invalid: url === null && draft.url.trim() !== '',
    insecure: url !== null && url.startsWith('http://'),
  }
}

/** 规范化用户输入的私有化地址：补协议、去尾部斜杠；非法返回 null */
export function normalizeServerUrl(input: string): string | null {
  const raw = input.trim()
  if (!raw || /\s/.test(raw)) return null
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
  try {
    const u = new URL(withScheme)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (!HOSTNAME_RE.test(u.hostname)) return null
    if (u.username || u.password || u.search || u.hash) return null
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}
