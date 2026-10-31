/**
 * [INPUT]: 接收用户填写的地址或历史服务器配置。
 * [OUTPUT]: 提供初始地址选择、服务器解析与地址规范化。
 * [POS]: 登录地址的唯一校验边界；历史地址优先，无历史记录时预填默认地址。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ServerConfig } from '@monkeyai/host-bridge'

const DEFAULT_SERVER_URL = 'https://demo.work.baizhi.cloud'

// 允许 localhost、域名和 IP 地址；普通单标签主机名不在允许范围内。
const HOSTNAME_RE = /^(?:localhost|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:]+\])$/i

/** 优先回填历史地址；无历史记录时预填默认地址，之后由用户编辑。 */
export function draftFrom(server: ServerConfig | null | undefined): string {
  return server?.url ?? DEFAULT_SERVER_URL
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
export function resolveServer(draft: string): ResolvedServer {
  const url = normalizeServerUrl(draft)
  return {
    server: url === null ? null : { kind: 'private', url },
    invalid: url === null && draft.trim() !== '',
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
