/**
 * [INPUT]: 依赖宿主账号、固定设备身份、可信代理 origin、平台协议与网络、Electron 存储和 Web 资源。
 * [OUTPUT]: 创建按完整设备键隔离的窗口 session；CSP 跟随 server 的 HTTP/HTTPS 与 WS/WSS，按账号清空数据。
 * [POS]: 远程窗口的存储与网络边界；会话数据仍由执行设备保存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, session, type Session } from 'electron'
import { desktopPlatform } from '../platform'
import { deviceKey, ErrorCode, type DeviceTarget } from '@monkeyai/protocol'
import { resolveWebResource, isTrustedNavigation, WEB_SCHEME } from './web-security'

const prepared = new WeakMap<Session, { serverUrl: string }>()
const opened = new Set<string>()
const clearing = new Set<string>()
const hash = (value: string): string => createHash('sha256').update(value).digest('hex')
const accountPrefix = (accountId: string): string => `monkeyai-device-${hash(accountId)}-`

/** 先关闭所属窗口，再调用。磁盘枚举覆盖本次启动尚未打开过的设备。 */
export async function clearDeviceSessions(accountId: string): Promise<void> {
  const prefix = accountPrefix(accountId)
  clearing.add(prefix)
  try {
    const names = new Set([...opened].filter(name => name.startsWith(prefix)))
    const entries = await readdir(join(app.getPath('sessionData'), 'Partitions'), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith(prefix) && /^[0-9a-f]{64}$/.test(entry.name.slice(prefix.length))) names.add(entry.name)
    }
    for (const name of names) {
      const isolated = session.fromPartition(`persist:${name}`)
      await isolated.closeAllConnections()
      await Promise.all([isolated.clearStorageData(), isolated.clearCache()])
    }
  } finally { clearing.delete(prefix) }
}

export function remoteWindowCsp(html: string, serverUrl: string): string {
  const server = new URL(serverUrl)
  if (!['http:', 'https:'].includes(server.protocol) || server.username || server.password) throw new Error('Invalid remote server')
  const ws = new URL(server.origin); ws.protocol = server.protocol === 'https:' ? 'wss:' : 'ws:'
  const origin = `${server.origin} ${ws.origin}`
  return html.replace(/connect-src([^";]*)/g, (_whole, sources: string) => `connect-src${sources} ${origin}`)
}

export function deviceSession(accountId: string, target: DeviceTarget, serverUrl: string, webDir: string, devUrl?: string): Session {
  const prefix = accountPrefix(accountId)
  if (clearing.has(prefix)) throw new Error(ErrorCode.deviceTargetChanged)
  const name = prefix + hash(deviceKey(target))
  const partition = `persist:${name}`
  const value = session.fromPartition(partition)
  opened.add(name)
  const previous = prepared.get(value)
  if (previous) { previous.serverUrl = serverUrl; return value }
  const configuration = { serverUrl }
  prepared.set(value, configuration)
  const responseForWindow = async (response: Response): Promise<Response> => {
    if (!(response.headers.get('Content-Type') ?? '').includes('text/html')) return response
    const headers = new Headers(response.headers)
    headers.delete('Content-Length'); headers.delete('Content-Encoding')
    return new Response(remoteWindowCsp(await response.text(), configuration.serverUrl), { status: response.status, headers })
  }
  desktopPlatform().registerPreviewProtocol(partition, WEB_SCHEME, async request => {
    const resource = await resolveWebResource(webDir, request.url)
    if ('status' in resource) return new Response(null, { status: resource.status })
    return responseForWindow(await desktopPlatform().fetch(pathToFileURL(resource.path).href))
  })
  if (devUrl) {
    const scheme = new URL(devUrl).protocol.slice(0, -1)
    desktopPlatform().registerPreviewProtocol(partition, scheme, async request => {
      // 应用资源和远程 API 使用显式票据；绕过该分区协议时不借用默认分区 Cookie。
      const response = await desktopPlatform().fetch(request, { credentials: 'omit' })
      return isTrustedNavigation(request.url, devUrl) ? responseForWindow(response) : response
    })
  }
  return value
}
