/**
 * [INPUT]: 依赖应用沙箱里的 Unix socket、扩展目录和共享浏览器帧协议。
 * [OUTPUT]: 提供 HarmonyBrowserBridge，以及把扩展复制到用户选择的普通目录。
 * [POS]: 鸿蒙外部浏览器的传输边界。浏览器只把 pipe 交给 ExtensionAbility，
 *        由 Ability 连到这里；不启动 monkeyai-browser-host。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { endianness } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { BROWSER_FRAME_LIMIT, BROWSER_PROTOCOL_VERSION, BROWSER_TOOL_NAMES, BrowserControlError, BrowserMessageReader, browserMessageFrames, type BrowserBridgeMessage, type BrowserBridgeRequest, type BrowserToolName, type BrowserWireResult } from '@monkeyai/protocol/browser'
import type { BrowserBridge } from './native-bridge'

/** 海泰 connectNative 的参数就是这个包名，不是桌面 host 名 */
export const HARMONY_BUNDLE_HOST = 'com.chaitin.monkeyai'
const SOCKET_NAME = 'control.sock'
const BRIDGE_NAME = 'bridge.json'
/** ExtensionAbility 只能看见这个沙箱路径，不能看见主进程解析出来的真实路径 */
export const HARMONY_BRIDGE_DIR = '/data/storage/el2/base/files/browser-host'
const HOST_MARKER = '.harmony-host'
type Pending = { connectionId: string; resolve(result: BrowserWireResult): void; reject(error: Error): void; cleanup(): void }
type Hello = { type: 'hello'; token: string; origin: string }

function frame(payload: Buffer): Buffer {
  if (!payload.length || payload.length > BROWSER_FRAME_LIMIT) throw new BrowserControlError('message_too_large')
  const header = Buffer.alloc(4)
  if (endianness() === 'LE') header.writeUInt32LE(payload.length, 0)
  else header.writeUInt32BE(payload.length, 0)
  return Buffer.concat([header, payload])
}

const LOCATION_NAME = 'browser-extension-location.json'
const PRIVATE_ROOTS = ['/data/storage', '/data/app/el1', '/data/app/el2']
/** 文件选择器里的公共目录会落在这里，对应 file://docs/storage/… */
const PUBLIC_ROOT = '/storage'
/** 这些是文件管理器的公共目录本身，不能把扩展直接放进去 */
const PUBLIC_DIRECTORY_ROOTS = [
  '/storage',
  '/storage/Users',
  '/storage/Users/currentUser',
  '/storage/Users/currentUser/Download',
  '/storage/Users/currentUser/Documents',
  '/storage/Users/currentUser/Desktop',
  '/storage/Users/currentUser/Pictures',
  '/storage/Users/currentUser/Videos',
  '/storage/Users/currentUser/Movies',
  '/storage/Users/currentUser/Music',
]
/** 华为浏览器只从这里的直接子目录加载未打包扩展 */
export const HUAWEI_EXTENSION_ROOT = '/storage/Users/currentUser/Download/com.huawei.hmos.browser'
export type HarmonyExtensionBrowser = 'haitai' | 'huawei'

function isInside(root: string, target: string): boolean {
  const fromRoot = relative(root, target)
  return fromRoot === '' || (!fromRoot.startsWith('..') && !isAbsolute(fromRoot))
}

/** 应用数据里的扩展，海泰和华为每次启动都要重新授权，所以不能把用户选的目录指回沙箱 */
export function isPrivateExtensionPath(target: string, userData: string): boolean {
  const resolved = resolve(target)
  return [resolve(userData), ...PRIVATE_ROOTS].some(root => isInside(root, resolved))
}

/** 只有文件管理器里的公共目录可以记住；沙箱和应用数据每次打开浏览器都要重新授权 */
export function isPublicExtensionPath(target: string, userData: string): boolean {
  const resolved = resolve(target)
  return !isPrivateExtensionPath(resolved, userData) && isInside(PUBLIC_ROOT, resolved)
}

/** 下载、文档这类公共目录本身，以及它们的上级。用户必须在里面新建空文件夹。 */
export function isPublicDirectoryRoot(target: string): boolean {
  const resolved = resolve(target)
  return PUBLIC_DIRECTORY_ROOTS.some(root => resolved === resolve(root))
}

/** 华为浏览器要求的空子目录：必须是固定目录的直接子目录，不能选目录本身。 */
export function isHuaweiExtensionDirectory(target: string): boolean {
  const fromRoot = relative(HUAWEI_EXTENSION_ROOT, resolve(target))
  return fromRoot !== '' && fromRoot !== '.' && !fromRoot.startsWith('..') && !isAbsolute(fromRoot) && !fromRoot.includes(sep)
}

export function readHarmonyExtensionLocation(userData: string): string | undefined {
  try {
    const saved = JSON.parse(readFileSync(join(userData, LOCATION_NAME), 'utf8')) as { path?: unknown }
    return typeof saved.path === 'string' && saved.path ? saved.path : undefined
  } catch { return undefined }
}

export function writeHarmonyExtensionLocation(userData: string, target: string): void {
  writeFileSync(join(userData, LOCATION_NAME), JSON.stringify({ path: target }), { mode: 0o644 })
}

/**
 * 只覆盖空目录，或上次我们写过的扩展目录。用户选中的文件夹本身就是浏览器要加载的目录。
 */
export function exportHarmonyExtension(source: string, target: string, version: string, browser: HarmonyExtensionBrowser = 'haitai'): void {
  assertExtensionDirectory(target, browser)
  publishHarmonyExtension(source, target, version)
}

function assertExtensionDirectory(target: string, browser: HarmonyExtensionBrowser): void {
  if (browser === 'huawei' && !isHuaweiExtensionDirectory(target)) throw new Error('extension_directory_huawei')
  if (isPublicDirectoryRoot(target) || resolve(target) === HUAWEI_EXTENSION_ROOT) throw new Error('extension_directory_root')
  if (existsSync(target)) {
    const entries = readdirSync(target)
    if (entries.length > 0 && !entries.includes(HOST_MARKER)) throw new Error('extension_directory_not_empty')
  }
}

/**
 * 只清目录里的文件，不删除用户选中的目录本身。
 * 鸿蒙文件选择器的授权落在这个目录上，rm 目录会 EPERM，新目录也不再带授权。
 */
function replaceDirectoryContents(source: string, target: string): void {
  try {
    mkdirSync(target, { recursive: true })
    for (const name of readdirSync(target)) rmSync(join(target, name), { recursive: true, force: true })
    cpSync(source, target, { recursive: true })
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') throw new Error(`extension_directory_unwritable: ${String(error)}`)
    throw error
  }
}

/** 把扩展复制到浏览器能直接加载的目录，并改写桌面 host 名 */
export function publishHarmonyExtension(source: string, target: string, version: string): void {
  if (!existsSync(join(source, 'manifest.json'))) throw new Error('browser_extension_missing')
  if (isPublicDirectoryRoot(target) || resolve(target) === HUAWEI_EXTENSION_ROOT) throw new Error('extension_directory_root')
  const marker = join(target, HOST_MARKER)
  if (existsSync(marker) && readFileSync(marker, 'utf8') === version && existsSync(join(target, 'manifest.json'))) return
  if (existsSync(target)) {
    const entries = readdirSync(target)
    if (entries.length > 0 && !entries.includes(HOST_MARKER)) throw new Error('extension_directory_not_empty')
  }
  replaceDirectoryContents(source, target)
  const worker = join(target, 'worker.js')
  if (existsSync(worker)) {
    const text = readFileSync(worker, 'utf8')
      .replaceAll(HARMONY_BUNDLE_HOST + '.browser.development', HARMONY_BUNDLE_HOST)
      .replaceAll(HARMONY_BUNDLE_HOST + '.browser', HARMONY_BUNDLE_HOST)
    writeFileSync(worker, text)
  }
  writeFileSync(marker, version, { mode: 0o644 })
}

/**
 * Ability 连到这个 socket，先发 hello，之后双向转发浏览器 pipe 上的原始帧。
 * socket 固定放在 /data/storage/el2/base/files/browser-host。
 * 不能用 userData 的真实路径：WebNativeMessaging 进程看不见那条路径，connect 会 ENOENT。
 */
export class HarmonyBrowserBridge extends EventEmitter implements BrowserBridge {
  private server: Server | null = null
  private sockets = new Map<string, Socket>()
  private readers = new Map<string, BrowserMessageReader>()
  private pending = new Map<string, Pending>()
  private starting: Promise<void> | null = null
  private stopping = false
  private token = ''
  version = 'harmony'
  private readonly directory: string
  private readonly origin: string
  constructor(directory: string, origin: string) { super(); this.directory = directory; this.origin = origin }

  start(): Promise<void> {
    if (this.starting) return this.starting
    this.stopping = false
    this.starting = new Promise((resolve, reject) => {
      try {
        mkdirSync(this.directory, { recursive: true, mode: 0o755 })
        chmodSync(this.directory, 0o755)
        this.token = randomBytes(32).toString('hex')
        const socketPath = join(this.directory, SOCKET_NAME)
        if (socketPath.length >= 108) throw new Error('browser_bridge_path_too_long')
        try { unlinkSync(socketPath) } catch { /* 上次退出没留下 socket */ }
        const server = this.server = createServer(socket => this.acceptSocket(socket))
        server.once('error', reject)
        server.listen(socketPath, () => {
          server.off('error', reject)
          chmodSync(socketPath, 0o666)
          writeFileSync(join(this.directory, BRIDGE_NAME), JSON.stringify({ socket: socketPath, token: this.token, origin: this.origin }) + '\n', { mode: 0o644 })
          resolve()
        })
      } catch (error) { reject(error instanceof Error ? error : new Error('native_host_unavailable')) }
    })
    this.starting.catch(() => { this.starting = null })
    return this.starting
  }

  private acceptSocket(socket: Socket): void {
    let buffer = Buffer.alloc(0), announced = false, connectionId = ''
    const fail = () => { socket.destroy(); if (announced) this.closed(connectionId) }
    socket.on('error', fail)
    socket.on('close', () => { if (announced) this.closed(connectionId) })
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      try {
        while (buffer.length >= 4) {
          const length = endianness() === 'LE' ? buffer.readUInt32LE(0) : buffer.readUInt32BE(0)
          if (!length || length > BROWSER_FRAME_LIMIT) throw new BrowserControlError('invalid_bridge_message')
          if (buffer.length < length + 4) return
          const payload = buffer.subarray(4, length + 4)
          buffer = buffer.subarray(length + 4)
          const message = JSON.parse(payload.toString('utf8')) as Hello | BrowserBridgeMessage
          if (!announced) {
            if (message.type !== 'hello' || message.token !== this.token || message.origin !== this.origin) throw new BrowserControlError('invalid_bridge_message')
            if (this.sockets.size >= 16) throw new BrowserControlError('browser_busy')
            connectionId = randomBytes(16).toString('hex')
            announced = true
            this.sockets.set(connectionId, socket)
            this.readers.set(connectionId, new BrowserMessageReader())
            this.emit('connected', connectionId)
            continue
          }
          const parsed = this.readers.get(connectionId)?.read(message)
          if (parsed) this.accept(connectionId, parsed)
        }
      } catch { fail() }
    })
  }

  welcome(connectionId: string, tools: BrowserToolName[] = BROWSER_TOOL_NAMES, options?: { locale?: string }): void {
    this.send(connectionId, { type: 'welcome', connectionId, protocol: BROWSER_PROTOCOL_VERSION, tools, ...(options?.locale ? { locale: options.locale } : {}) })
  }
  reject(connectionId: string, reason: string): void { this.send(connectionId, { type: 'rejected', reason }) }
  private accept(connectionId: string, message: Exclude<BrowserBridgeMessage, { type: 'chunk' }>): void {
    if (message.type === 'event') { this.emit('event', connectionId, message.event); return }
    if (message.type !== 'response' || typeof message.id !== 'string') throw new BrowserControlError('invalid_bridge_message')
    const pending = this.pending.get(message.id)
    if (!pending || pending.connectionId !== connectionId) return
    pending.cleanup(); this.pending.delete(message.id)
    if (message.error) pending.reject(new BrowserControlError(/^[a-z_]{1,80}$/.test(message.error.code) ? message.error.code : 'browser_operation_failed', '', message.error.uncertain === true))
    else pending.resolve(message.result ?? {})
  }
  private send(connectionId: string, message: Exclude<BrowserBridgeMessage, { type: 'chunk' }>): void {
    const socket = this.sockets.get(connectionId)
    if (!socket) throw new BrowserControlError('browser_disconnected')
    for (const item of browserMessageFrames(message, randomUUID())) socket.write(frame(Buffer.from(item)))
  }
  request(connectionId: string, request: BrowserBridgeRequest, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<BrowserWireResult> {
    if (options.signal?.aborted) return Promise.reject(new BrowserControlError('cancelled'))
    if (this.pending.size >= 128) return Promise.reject(new BrowserControlError('browser_busy'))
    return new Promise((resolve, reject) => {
      const id = randomUUID()
      const cancel = (code: string) => {
        this.pending.get(id)?.cleanup(); this.pending.delete(id)
        if (request.kind === 'execute') {
          try { this.send(connectionId, { type: 'request', id: randomUUID(), request: { kind: 'cancel', operationId: request.operationId } }) } catch { /* 扩展侧断开时本地也会停 */ }
        }
        reject(new BrowserControlError(code, '', request.kind === 'execute' || request.kind === 'open'))
      }
      const timer = setTimeout(() => cancel('operation_timeout'), options.timeoutMs ?? 10_000)
      const abort = () => cancel('cancelled')
      const cleanup = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', abort) }
      this.pending.set(id, { connectionId, resolve, reject, cleanup })
      options.signal?.addEventListener('abort', abort, { once: true })
      try { this.send(connectionId, { type: 'request', id, request }) } catch (error) { cleanup(); this.pending.delete(id); reject(error instanceof Error ? error : new Error('browser_disconnected')) }
    })
  }
  private closed(id: string): void {
    if (!this.readers.has(id)) return
    this.readers.get(id)?.clear(); this.readers.delete(id)
    this.sockets.get(id)?.destroy(); this.sockets.delete(id)
    for (const [requestId, pending] of this.pending) if (pending.connectionId === id) {
      pending.cleanup(); pending.reject(new BrowserControlError('browser_disconnected', '', true)); this.pending.delete(requestId)
    }
    this.emit('disconnected', id)
  }
  stop(): Promise<void> {
    this.stopping = true
    this.starting = null
    for (const id of [...this.readers.keys()]) this.closed(id)
    const server = this.server
    this.server = null
    if (!server) return Promise.resolve()
    return new Promise(resolve => server.close(() => {
      try { unlinkSync(join(this.directory, SOCKET_NAME)) } catch { /* 已删除 */ }
      if (!this.stopping) return
      resolve()
    }))
  }
}
