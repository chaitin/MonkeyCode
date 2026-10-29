/**
 * [INPUT]: 依赖设备身份、平台协议、限定服务器的宿主请求、Electron 存储和分区原子重命名。
 * [OUTPUT]: 提供设备分区、迁移和账号清理；响应头 CSP 放行控制面，可信开发页面按哈希授权初始化脚本。
 * [POS]: 远程窗口的存储与网络边界；会话数据仍由执行设备保存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { webContentCsp } from './design-csp'
import { createHash } from 'node:crypto'
import { lstatSync, renameSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, session, type Session } from 'electron'
import { desktopPlatform } from '../platform'
import { fetchWithServerCertificate } from './server-certificates'
import { CodedError, deviceKey, ErrorCode, type DeviceTarget } from '@monkeyai/protocol'
import { resolveWebResource, isTrustedNavigation, WEB_SCHEME } from './web-security'

const prepared = new WeakMap<Session, { serverUrl: string }>()
const opened = new Set<string>()
const clearing = new Set<string>()
const hash = (value: string): string => createHash('sha256').update(value).digest('hex')
// 每部分保留 128 位摘要，避免两个完整 SHA-256 把 Win7 的数据库路径撑过 MAX_PATH。
const PARTITION_HASH_LENGTH = 32
const shortHash = (value: string): string => hash(value).slice(0, PARTITION_HASH_LENGTH)
const accountPrefix = (accountId: string): string => `monkeyai-device-v2-${shortHash(accountId)}-`
const legacyPrefix = (accountId: string): string => `monkeyai-device-${hash(accountId)}-`
const belongsToAccount = (name: string, accountId: string): boolean =>
  [{ prefix: accountPrefix(accountId), length: PARTITION_HASH_LENGTH }, { prefix: legacyPrefix(accountId), length: 64 }].some(({ prefix, length }) => name.startsWith(prefix) && new RegExp(`^[0-9a-f]{${length}}$`).test(name.slice(prefix.length)))

function directoryExists(path: string): boolean {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return false
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Device partition is not a regular directory')
  return true
}

/** 创建 Session 前整体搬迁，保留未确认提交；冲突或失败不能降级成空分区。 */
function migratePartition(accountId: string, target: DeviceTarget, name: string): void {
  const directory = join(app.getPath('sessionData'), 'Partitions')
  const previous = join(directory, legacyPrefix(accountId) + hash(deviceKey(target)))
  const next = join(directory, name)
  try {
    const existed = directoryExists(next)
    if (!directoryExists(previous)) return
    if (existed) throw new Error('Both legacy and current device partitions exist')
    renameSync(previous, next)
  } catch (error) {
    console.warn('[device-session] cannot open or migrate the device partition', error)
    throw new CodedError(ErrorCode.deviceStorageUnavailable, error)
  }
}

/** 先关闭所属窗口，再调用。磁盘枚举覆盖本次启动尚未打开过的设备。 */
export async function clearDeviceSessions(accountId: string): Promise<void> {
  const prefix = accountPrefix(accountId)
  clearing.add(prefix)
  try {
    const names = new Set([...opened].filter(name => belongsToAccount(name, accountId)))
    const entries = await readdir(join(app.getPath('sessionData'), 'Partitions'), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const entry of entries) {
      if (entry.isDirectory() && belongsToAccount(entry.name, accountId)) names.add(entry.name)
    }
    for (const name of names) {
      const isolated = session.fromPartition(`persist:${name}`)
      await isolated.closeAllConnections()
      await Promise.all([isolated.clearStorageData(), isolated.clearCache()])
    }
  } finally { clearing.delete(prefix) }
}

export function remoteWindowCsp(policy: string, serverUrl: string): string {
  const server = new URL(serverUrl)
  if (!['http:', 'https:'].includes(server.protocol) || server.username || server.password) throw new Error('Invalid remote server')
  const ws = new URL(server.origin); ws.protocol = server.protocol === 'https:' ? 'wss:' : 'ws:'
  const origin = `${server.origin} ${ws.origin}`
  return policy.replace(/(^|;)(\s*connect-src(?=\s|;|$)[^;]*)/g, (_whole, separator: string, directive: string) => `${separator}${directive} ${origin}`)
}

export function deviceSession(accountId: string, target: DeviceTarget, serverUrl: string, webDir: string, devUrl?: string): Session {
  const prefix = accountPrefix(accountId)
  if (clearing.has(prefix)) throw new Error(ErrorCode.deviceTargetChanged)
  const name = prefix + shortHash(deviceKey(target))
  if (!opened.has(name)) migratePartition(accountId, target, name)
  const partition = `persist:${name}`
  const value = session.fromPartition(partition)
  opened.add(name)
  const previous = prepared.get(value)
  if (previous) { previous.serverUrl = serverUrl; return value }
  const configuration = { serverUrl }
  prepared.set(value, configuration)
  const responseForWindow = async (response: Response, development = false): Promise<Response> => {
    if (!(response.headers.get('Content-Type') ?? '').includes('text/html')) return response
    const html = await response.text()
    const headers = new Headers(response.headers)
    headers.delete('Content-Length'); headers.delete('Content-Encoding')
    // 页面 meta 已删除；控制面和设计资源来源都必须写入实际生效的响应头。
    let policy = remoteWindowCsp(webContentCsp(), configuration.serverUrl)
    if (development) {
      // 旧内核的协议拦截可能在 304 后丢失响应头；开发 HTML 与哈希必须一起重新生成。
      headers.set('Cache-Control', 'no-store')
      headers.delete('ETag'); headers.delete('Last-Modified')
      // Vite 的 React Refresh preamble 是内联模块；只授权可信开发页面本次返回的脚本。
      const hashes = new Set<string>()
      for (const [, attributes, script] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
        if (!script.trim() || /\bsrc\s*=/i.test(attributes)) continue
        // HTML 解析器会统一换行；哈希须保留其他空白，与浏览器实际执行的字节一致。
        hashes.add(`'sha256-${createHash('sha256').update(script.replace(/\r\n?/g, '\n')).digest('base64')}'`)
      }
      if (hashes.size) policy = policy.replace(/script-src[^;]*/, directive => `${directive} ${[...hashes].join(' ')}`)
    }
    headers.set('Content-Security-Policy', policy)
    return new Response(html, { status: response.status, headers })
  }
  desktopPlatform().registerPreviewProtocol(partition, WEB_SCHEME, async request => {
    const resource = await resolveWebResource(webDir, request.url)
    if ('status' in resource) return new Response(null, { status: resource.status })
    return responseForWindow(await desktopPlatform().fetch(pathToFileURL(resource.path).href))
  })
  if (!app.isPackaged && devUrl) {
    const scheme = new URL(devUrl).protocol.slice(0, -1)
    desktopPlatform().registerPreviewProtocol(partition, scheme, async request => {
      // 应用资源和远程 API 使用显式票据；绕过该分区协议时不借用默认分区 Cookie。
      const trusted = isTrustedNavigation(request.url, devUrl)
      const init: RequestInit = { credentials: 'omit' }
      if (trusted && request.headers.get('Accept')?.includes('text/html')) {
        const headers = new Headers(request.headers)
        headers.delete('If-None-Match'); headers.delete('If-Modified-Since')
        init.headers = headers
        init.cache = 'no-store'
      }
      const response = await fetchWithServerCertificate(request, init, configuration.serverUrl)
      return trusted ? responseForWindow(response, true) : response
    })
  }
  return value
}
