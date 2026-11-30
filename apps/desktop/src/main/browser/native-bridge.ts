/**
 * [INPUT]: 依赖本机桥接子进程、标准输入输出和共享浏览器帧协议。
 * [OUTPUT]: 提供 BrowserBridge 契约与 NativeBrowserBridge，关联请求、取消、连接及重启状态事件；握手与后续广播携带桌面语言。
 * [POS]: BrowserService 与浏览器扩展之间的传输及监督边界；启用后退避重启，主动停用后取消恢复。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { endianness } from 'node:os'
import { initialRestartState, recordReady, recordUnexpectedExit, restartDelayMs, RESTART_COOLDOWN_MS, RESTART_BACKOFF_MAX_MS } from '../restart-policy.ts'
import { BROWSER_FRAME_LIMIT, BROWSER_PROTOCOL_VERSION, BROWSER_TOOL_NAMES, BrowserControlError, BrowserMessageReader, browserMessageFrames, negotiateBrowserProtocol, type BrowserBridgeMessage, type BrowserBridgeRequest, type BrowserExtensionEvent, type BrowserToolName, type BrowserWireResult } from '@monkeyai/protocol/browser'

type Pending = { connectionId: string; resolve(result: BrowserWireResult): void; reject(error: Error): void; cleanup(): void }
export interface BrowserBridge {
  on(event: 'connected', listener: (id: string) => void): this
  on(event: 'disconnected', listener: (id: string) => void): this
  on(event: 'event', listener: (id: string, event: BrowserExtensionEvent) => void): this
  request(connectionId: string, request: BrowserBridgeRequest, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<BrowserWireResult>
  welcome(connectionId: string, tools?: BrowserToolName[], options?: { locale?: string; fullControl?: boolean }): void
  reject?(connectionId: string, reason: string): void
}

export class NativeBrowserBridge extends EventEmitter implements BrowserBridge {
  private child: ChildProcessWithoutNullStreams | null = null
  private readers = new Map<string, BrowserMessageReader>()
  private pending = new Map<string, Pending>()
  private starting: Promise<void> | null = null
  private stopping = false
  private stopPromise: Promise<void> | null = null
  private generation = 0
  private cancelStart: (() => void) | null = null
  private restart = initialRestartState()
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private settledTimer: ReturnType<typeof setTimeout> | null = null
  private readonly executable: string
  version = ''
  constructor(executable: string) { super(); this.executable = executable }

  start(): Promise<void> {
    this.stopping = false
    const generation = this.generation
    if (this.stopPromise) return this.stopPromise.then(() => {
      if (this.stopping || generation !== this.generation) throw new BrowserControlError('cancelled')
      return this.start()
    })
    if (this.starting) return this.starting
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.restart = initialRestartState()
    return this.launch()
  }
  private launch(): Promise<void> {
    let resolve!: () => void, reject!: (error: Error) => void
    const started = this.starting = new Promise<void>((yes, no) => { resolve = yes; reject = no })
    this.cancelStart = () => reject(new BrowserControlError('cancelled'))
    let child: ChildProcessWithoutNullStreams
    try {
      child = this.child = spawn(this.executable, ['--listen'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, NODE_OPTIONS: undefined, ELECTRON_RUN_AS_NODE: undefined } })
    } catch {
      this.starting = null; this.cancelStart = null
      reject(new BrowserControlError('native_host_unavailable'))
      this.unavailable('native_host_unavailable', true)
      return started
    }
    let ready = false, buffer = Buffer.alloc(0), reason = 'native_host_unavailable', retryable = true
    const timer = setTimeout(() => { reject(new BrowserControlError('native_host_start_timeout')); child.kill('SIGKILL') }, 5000)
    child.stderr.on('data', () => {}) // Protocol errors are represented as status codes, never raw page data.
    child.stdin.on('error', () => child.kill('SIGKILL'))
    child.on('error', () => {
      if (this.child !== child) return
      clearTimeout(timer)
      reject(new BrowserControlError('native_host_unavailable'))
      // A failed spawn closes without exit; an already running child must die
      // before its replacement can be launched.
      if (child.pid) child.kill('SIGKILL')
    })
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.child !== child || this.stopping || this.stopPromise) return
      buffer = Buffer.concat([buffer, chunk])
      try {
        while (this.child === child && !this.stopping && !this.stopPromise && buffer.length >= 4) {
          const length = endianness() === 'LE' ? buffer.readUInt32LE(0) : buffer.readUInt32BE(0)
          if (!length || length > BROWSER_FRAME_LIMIT) throw new BrowserControlError('invalid_bridge_message')
          if (buffer.length < length + 4) break
          const event = JSON.parse(buffer.subarray(4, 4 + length).toString('utf8')) as { type: string; connectionId?: string; message?: unknown; protocol?: number; version?: string }
          buffer = buffer.subarray(4 + length)
          if (event.type === 'ready') {
            negotiateBrowserProtocol(event.protocol ?? 1)
            if (ready || event.version !== undefined && (typeof event.version !== 'string' || event.version.length > 80)) throw new BrowserControlError('invalid_bridge_message')
            this.version = event.version ?? 'legacy'; ready = true; clearTimeout(timer); this.cancelStart = null
            // A helper that says ready then immediately crashes is not healthy.
            this.settledTimer = setTimeout(() => { this.settledTimer = null; this.restart = recordReady() }, RESTART_BACKOFF_MAX_MS)
            this.settledTimer.unref()
            resolve(); this.emit('ready'); continue
          }
          if (!ready || typeof event.connectionId !== 'string' || !/^[a-f0-9]{32}$/.test(event.connectionId)) throw new BrowserControlError('invalid_bridge_message')
          if (event.type === 'connect') { this.readers.set(event.connectionId, new BrowserMessageReader()); this.emit('connected', event.connectionId) }
          else if (event.type === 'disconnect') this.closed(event.connectionId)
          else if (event.type === 'message') {
            const message = this.readers.get(event.connectionId)?.read(event.message)
            if (message) this.accept(event.connectionId, message)
          } else throw new BrowserControlError('invalid_bridge_message')
        }
      } catch (error) {
        clearTimeout(timer)
        if (error instanceof Error && error.message === 'version_mismatch') { reason = 'version_mismatch'; retryable = false }
        if (!ready) reject(error instanceof Error ? error : new BrowserControlError('invalid_bridge_message'))
        child.kill('SIGKILL')
      }
    })
    const exited = () => {
      clearTimeout(timer)
      if (!ready) reject(new BrowserControlError('native_host_unavailable'))
      if (this.child !== child) return
      if (this.settledTimer) clearTimeout(this.settledTimer)
      this.settledTimer = null
      this.child = null; this.starting = null; this.cancelStart = null; this.version = ''
      for (const id of [...this.readers.keys()]) this.closed(id)
      if (!this.stopping && !this.stopPromise) this.unavailable(reason, retryable)
    }
    child.once('exit', exited)
    child.once('close', exited)
    return started
  }
  private unavailable(reason: string, retryable: boolean): void {
    if (retryable) {
      this.restart = recordUnexpectedExit(this.restart, Date.now())
      const delay = restartDelayMs(this.restart, Date.now()) ?? RESTART_COOLDOWN_MS
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null
        if (!this.stopping && !this.stopPromise && !this.child) void this.launch().catch(() => {}) // Failure is published and rescheduled by the lifecycle handlers.
      }, delay)
      this.retryTimer.unref()
    }
    this.emit('unavailable', reason)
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
    if (!this.child || !this.readers.has(connectionId)) throw new BrowserControlError('browser_disconnected')
    for (const frame of browserMessageFrames(message, randomUUID())) {
      const value = Buffer.from(JSON.stringify({ type: 'send', connectionId, message: JSON.parse(frame) }))
      if (value.length > BROWSER_FRAME_LIMIT) throw new BrowserControlError('message_too_large')
      const header = Buffer.alloc(4)
      if (endianness() === 'LE') header.writeUInt32LE(value.length)
      else header.writeUInt32BE(value.length)
      this.child.stdin.write(Buffer.concat([header, value]), error => { if (error) this.closed(connectionId) })
    }
  }
  request(connectionId: string, request: BrowserBridgeRequest, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<BrowserWireResult> {
    if (options.signal?.aborted) return Promise.reject(new BrowserControlError('cancelled'))
    if (this.pending.size >= 128) return Promise.reject(new BrowserControlError('browser_busy'))
    return new Promise((resolve, reject) => {
      const id = randomUUID()
      const cancel = (code: string) => {
        this.pending.get(id)?.cleanup(); this.pending.delete(id)
        if (request.kind === 'execute') {
          try { this.send(connectionId, { type: 'request', id: randomUUID(), request: { kind: 'cancel', operationId: request.operationId } }) } catch { /* The disconnected extension also stops locally. */ }
        }
        // A lost acknowledgement can still leave a created tab behind in the browser.
        reject(new BrowserControlError(code, '', request.kind === 'execute' || request.kind === 'open'))
      }
      const timer = setTimeout(() => cancel('operation_timeout'), options.timeoutMs ?? 10_000)
      const abort = () => cancel('cancelled')
      const cleanup = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', abort) }
      this.pending.set(id, { connectionId, resolve, reject, cleanup })
      options.signal?.addEventListener('abort', abort, { once: true })
      try { this.send(connectionId, { type: 'request', id, request }) } catch (error) { cleanup(); this.pending.delete(id); reject(error) }
    })
  }
  private closed(id: string): void {
    this.readers.get(id)?.clear(); this.readers.delete(id)
    for (const [requestId, pending] of this.pending) if (pending.connectionId === id) {
      pending.cleanup(); pending.reject(new BrowserControlError('browser_disconnected', '', true)); this.pending.delete(requestId)
    }
    this.emit('disconnected', id)
  }
  stop(): Promise<void> {
    this.stopping = true
    this.generation++
    if (this.retryTimer) clearTimeout(this.retryTimer)
    if (this.settledTimer) clearTimeout(this.settledTimer)
    this.retryTimer = null; this.settledTimer = null
    this.cancelStart?.(); this.cancelStart = null
    if (this.stopPromise) return this.stopPromise
    const child = this.child
    if (!child) return Promise.resolve()
    for (const id of [...this.readers.keys()]) this.closed(id)
    const stopped = this.stopPromise = new Promise<void>(resolve => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 500)
      const done = () => { clearTimeout(timer); resolve() }
      timer.unref(); child.once('exit', done); child.once('close', done)
      child.stdin.end()
    })
    void stopped.then(() => { if (this.stopPromise === stopped) this.stopPromise = null })
    return stopped
  }
}
