/**
 * [INPUT]: 依赖当前账号、公开 branding 的 client_updates、平台更新目录与内置 CA 请求。
 * [OUTPUT]: 按登录服务器解析 desktop/runtime 更新根；账号切换丢弃迟到响应，非法配置回报错误。
 * [POS]: 桌面更新源发现与缓存边界；本模块只读公开品牌字段，不处理登录凭据或安装。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readServerClientUpdates, type ServerClientUpdates } from '@monkeyai/host-bridge'
import { clientFeed, joinClientFeed, oemOfflineFeed } from '@monkeyai/protocol/client-updates'
import { addAccountChangeListener, currentAccount } from './accounts'
import { desktopPlatform } from '../platform'
import { fetchWithServerCertificate } from './server-certificates'
import type { UpdaterHandle } from './updater'

const CACHE_MS = 60_000
const cache = new Map<string, { at: number; value: ServerClientUpdates }>()

export async function currentOemFeed(component: 'desktop' | 'runtime'): Promise<string | null> {
  const server = currentAccount()?.server.url
  if (!server) return null
  const result = await readServerClientUpdates(server, (input, init) => fetchWithServerCertificate(input, init, server))
  if (currentAccount()?.server.url !== server) return null
  const base = oemOfflineFeed(result, component, server)
  return base && component === 'desktop' ? joinClientFeed(base, desktopPlatform().updateTargetPath) : base
}

/** 同一服务器的更新源短暂缓存；品牌读取失败不记住，下一轮账号通知可重试。 */
export async function clientUpdatesFor(serverUrl: string): Promise<ServerClientUpdates> {
  const hit = cache.get(serverUrl)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value
  const value = await readServerClientUpdates(serverUrl, (input, init) => fetchWithServerCertificate(input, init, serverUrl))
  if (value.state !== 'unavailable') cache.set(serverUrl, { at: Date.now(), value })
  return value
}

/** 桌面组件目录后必须再接平台/架构；online 未下发地址时返回 null 交给内置源。 */
export function desktopUpdateFeed(discovery: ServerClientUpdates, serverUrl: string, targetPath: string): string | null {
  if (discovery.state !== 'valid') return null
  const base = clientFeed(discovery.value, 'desktop', serverUrl)
  return base ? joinClientFeed(base, targetPath) : null
}

export interface UpdateSourceOptions {
  targetPath?: string
  account?: () => { server: { url: string } } | null
  subscribe?: (listener: () => void) => () => void
  read?: (serverUrl: string) => Promise<ServerClientUpdates>
}

/** 登录、切换服务器或退出时重新解析；只有最后一次请求能改到更新器。 */
export function setupUpdateSource(handle: UpdaterHandle, options: UpdateSourceOptions = {}): () => void {
  const targetPath = options.targetPath ?? desktopPlatform().updateTargetPath
  const account = options.account ?? currentAccount
  const subscribe = options.subscribe ?? addAccountChangeListener
  const read = options.read ?? clientUpdatesFor
  let applied: string | null | undefined
  let generation = 0
  const apply = async () => {
    const current = account()
    const server = current?.server.url ?? null
    if (server === applied) return
    const token = ++generation
    handle.setServerFeed(null)
    if (!server) {
      applied = null
      return
    }
    let discovery: ServerClientUpdates
    try {
      discovery = await read(server)
    } catch {
      if (token === generation) applied = undefined
      return
    }
    if (token !== generation) return
    if (discovery.state === 'invalid') {
      applied = server
      handle.reportSourceError(discovery.message)
      return
    }
    applied = server
    if (discovery.state !== 'valid') return
    try {
      handle.setServerFeed(desktopUpdateFeed(discovery, server, targetPath))
    } catch (error) {
      handle.reportSourceError((error as Error).message)
    }
  }
  void apply()
  return subscribe(() => { void apply() })
}
