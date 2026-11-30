/**
 * [INPUT]: 接收公开 branding 的 client_updates 字段与当前登录服务器地址。
 * [OUTPUT]: 校验 online/offline 模式与三个组件目录，按组件解析更新根并生成 /client-dl/ 本地回退。
 * [POS]: 桌面、手机与独立 runtime 共用的更新源发现协议；只解析地址，不发起网络请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

export type ClientUpdateMode = 'online' | 'offline'
export type ClientUpdateComponent = 'desktop' | 'mobile' | 'runtime'

export interface ClientUpdates {
  mode: ClientUpdateMode
  /** 服务端给出的组件目录，末尾带斜杠；缺失表示该组件没有下发地址。 */
  feedUrls: Partial<Record<ClientUpdateComponent, string>>
}

export type ClientUpdatesField =
  | { state: 'absent' }
  | { state: 'valid'; value: ClientUpdates }
  | { state: 'invalid'; message: string }

const COMPONENTS: readonly ClientUpdateComponent[] = ['desktop', 'mobile', 'runtime']
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

function invalid(message: string): ClientUpdatesField {
  return { state: 'invalid', message }
}

/** 组件目录统一成带尾斜杠的绝对 HTTPS 地址；本机回环保留 http 供本地联调。 */
function componentUrl(value: string, component: ClientUpdateComponent): string {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error(`${component} 更新地址不是合法 URL`)
  }
  const local = url.protocol === 'http:' && LOOPBACK.has(url.hostname)
  if ((url.protocol !== 'https:' && !local) || !url.hostname || url.username || url.password || url.search || url.hash) {
    throw new Error(`${component} 更新地址必须是 HTTPS，且不能带凭据、查询参数或片段`)
  }
  return url.href.endsWith('/') ? url.href : url.href + '/'
}

/**
 * 解析 branding 的 client_updates。字段缺失/null 表示旧服务端，按内置源处理；
 * 显式下发但结构或地址非法时返回 invalid，客户端不得静默回退公网。
 */
export function parseClientUpdates(value: unknown): ClientUpdatesField {
  if (value === undefined || value === null) return { state: 'absent' }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('client_updates 必须是对象')
  const record = value as Record<string, unknown>
  const mode = record.mode
  if (mode !== 'online' && mode !== 'offline') return invalid('client_updates.mode 必须是 online 或 offline')
  const rawFeeds = record.feed_urls
  if (rawFeeds !== undefined && rawFeeds !== null && (typeof rawFeeds !== 'object' || Array.isArray(rawFeeds))) {
    return invalid('client_updates.feed_urls 必须是对象')
  }
  const feeds: Partial<Record<ClientUpdateComponent, string>> = {}
  for (const component of COMPONENTS) {
    const raw = rawFeeds ? (rawFeeds as Record<string, unknown>)[component] : undefined
    if (raw === undefined || raw === null) continue
    if (typeof raw !== 'string') return invalid(`client_updates.feed_urls.${component} 必须是字符串`)
    if (!raw.trim()) continue
    try {
      feeds[component] = componentUrl(raw, component)
    } catch (error) {
      return invalid((error as Error).message)
    }
  }
  return { state: 'valid', value: { mode, feedUrls: feeds } }
}

/** 离线模式缺少组件地址时使用的实例本地目录；在线模式没有该回退。 */
export function localClientFeed(serverUrl: string, component: ClientUpdateComponent): string {
  let url: URL
  try {
    url = new URL(serverUrl)
  } catch {
    throw new Error('当前服务器地址无法生成更新目录')
  }
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) {
    throw new Error('当前服务器地址无法生成更新目录')
  }
  const suffix = component === 'desktop' ? 'desktop' : component === 'mobile' ? 'mobile' : 'desktop/runtime'
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/client-dl/${suffix}/`
  return url.href
}

/** 返回组件更新根；online 且未下发地址时返回 null，由调用方沿用内置源。 */
export function clientFeed(
  updates: ClientUpdates,
  component: ClientUpdateComponent,
  serverUrl: string,
): string | null {
  return updates.feedUrls[component] ?? (updates.mode === 'offline' ? localClientFeed(serverUrl, component) : null)
}

/** 定制客户端只能使用实例明确开启的离线分发，不能回退到厂商源。 */
export function oemOfflineFeed(field: ClientUpdatesField | { state: 'unavailable' }, component: ClientUpdateComponent, serverUrl: string): string | null {
  if (field.state === 'invalid') throw new Error(field.message)
  return field.state === 'valid' && field.value.mode === 'offline' ? clientFeed(field.value, component, serverUrl) : null
}

/** 在组件目录后追加平台相对路径，保留目录尾斜杠。 */
export function joinClientFeed(base: string, relative: string): string {
  const url = new URL(base)
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname) throw new Error('更新根地址无效')
  const segments = relative.split('/').filter(Boolean)
  if (segments.some(segment => !/^[a-zA-Z0-9._-]+$/.test(segment) || segment === '.' || segment === '..')) {
    throw new Error('更新目标路径无效')
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${segments.join('/')}${segments.length ? '/' : ''}`
  url.search = ''
  url.hash = ''
  return url.href
}
