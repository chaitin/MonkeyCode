import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { EventEmitter } from 'node:events'
import type { EngineMessage } from '@monkeyai/protocol'

// ohmyagent --stdio 的 NDJSON JSON-RPC 2.0 客户端：一行一个 JSON，请求带 id，通知没有 id。

export class EngineRpcError extends Error {
  code: number
  constructor(code: number, message: string) {
    super(message)
    this.name = 'EngineRpcError'
    this.code = code
  }
}

/** 引擎在限定时间内没有回复；调用方按方法决定是重试、放弃还是重启引擎。 */
export class EngineTimeoutError extends Error {
  method: string
  timeoutMs: number
  constructor(method: string, timeoutMs: number) {
    super(`engine did not answer ${method} within ${timeoutMs}ms`)
    this.name = 'EngineTimeoutError'
    this.method = method
    this.timeoutMs = timeoutMs
  }
}

/** 超时之后才到的回复：成功带 result，引擎报错或退出带 error */
export type LateReply = { result: unknown; error?: undefined } | { result?: undefined; error: Error }

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  sessionId?: string
  method: string
  timer?: NodeJS.Timeout
  onLate?: (reply: LateReply) => void
  /** 已经以超时拒绝过调用方，条目只为等迟到回复而留着 */
  timedOut?: boolean
}

export interface SpawnOptions {
  bin: string
  args: string[]
  cwd?: string
  env: NodeJS.ProcessEnv
}

export interface CallOptions {
  /** 超时后拒绝这一条请求；迟到的回复静默丢弃，除非给了 onLate。不传则一直等到引擎退出。 */
  timeoutMs?: number
  /**
   * 超时之后仍关心结果的调用方在这里接迟到的回复。创建会话就是这种：调用方已经放弃，
   * 引擎那边却可能建成了一个实例，不知道它建成了就没法把它清掉。引擎退出时以 error 收尾。
   */
  onLate?: (reply: LateReply) => void
}

export class NdjsonRpc extends EventEmitter {
  private proc: ChildProcess
  private nextId = 0
  private pending = new Map<number, Pending>()
  private closed = false

  constructor(opts: SpawnOptions) {
    super()
    this.proc = spawn(opts.bin, opts.args, { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'] })
    createInterface({ input: this.proc.stdout! }).on('line', (line) => this.handleLine(line))
    createInterface({ input: this.proc.stderr! }).on('line', (line) => this.emit('stderr', line))
    // exit 与 close 谁先到都算结束；spawn 失败时只有 close。
    this.proc.on('exit', (code) => this.finish(code))
    this.proc.on('close', (code) => this.finish(code))
    this.proc.on('error', (err) => this.emit('stderr', `spawn error: ${err.message}`))
    // 引擎先于 exit 事件断开 stdin 时，写入会以 EPIPE 报错；没有监听器就是整个运行时崩溃。
    this.proc.stdin!.on('error', (err) => {
      this.emit('stderr', `stdin error: ${err.message}`)
      this.rejectAll(err)
      // 通道已坏，进程即使还活着也无法再通信；让它退出，exit 事件负责收尾。
      if (!this.closed) this.proc.kill()
    })
  }

  get pid(): number | undefined {
    return this.proc.pid
  }

  private finish(code: number | null): void {
    if (this.closed) return
    this.closed = true
    this.rejectAll(new Error(`engine exited with code ${code}`))
    this.emit('exit', code)
  }

  private rejectAll(error: Error): void {
    const entries = [...this.pending.values()]
    this.pending.clear()
    for (const p of entries) {
      clearTimeout(p.timer)
      if (p.timedOut) p.onLate?.({ error })
      else p.reject(error)
    }
  }

  private handleLine(line: string): void {
    if (!line.trim()) return
    let msg: EngineMessage
    try {
      msg = JSON.parse(line)
    } catch {
      this.emit('stderr', `unparseable line: ${line.slice(0, 200)}`)
      return
    }
    if (msg.id !== undefined && msg.id !== null && msg.method === undefined) {
      const p = this.pending.get(Number(msg.id))
      // 已超时或已被拒绝的请求，其迟到回复不再有人等
      if (!p) return
      this.pending.delete(Number(msg.id))
      clearTimeout(p.timer)
      if (p.sessionId) this.emit('exchange', { sessionId: p.sessionId, direction: 'in', message: msg, requestMethod: p.method })
      if (p.timedOut) p.onLate?.(msg.error ? { error: new EngineRpcError(msg.error.code, msg.error.message) } : { result: msg.result })
      else if (msg.error) p.reject(new EngineRpcError(msg.error.code, msg.error.message))
      else p.resolve(msg.result)
      return
    }
    if (msg.method) this.emit('notification', msg.method, msg.params, msg)
  }

  call<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string, options: CallOptions = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error('engine is not running'))
    const stdin = this.proc.stdin
    if (!stdin || !stdin.writable || stdin.destroyed) return Promise.reject(new Error('engine stdin is not writable'))
    return new Promise<T>((resolve, reject) => {
      const id = ++this.nextId
      const message: EngineMessage = { jsonrpc: '2.0', id, method, params }
      // 同步观察者先持久化；失败时不能把未经记录的用户操作送往引擎。
      if (sessionId) this.emit('exchange', { sessionId, direction: 'out', message })
      const entry: Pending = { resolve: resolve as (v: unknown) => void, reject, sessionId, method, onLate: options.onLate }
      if (options.timeoutMs) {
        entry.timer = setTimeout(() => {
          if (this.pending.get(id) !== entry) return
          // 要接迟到回复的条目留在表里，直到回复到达或引擎退出
          if (entry.onLate) entry.timedOut = true
          else this.pending.delete(id)
          reject(new EngineTimeoutError(method, options.timeoutMs!))
        }, options.timeoutMs)
      }
      this.pending.set(id, entry)
      stdin.write(JSON.stringify(message) + '\n', (error) => {
        // 写入失败只影响这一条；通道级错误另由 stdin 的 error 事件处理
        if (!error || this.pending.get(id) !== entry) return
        this.pending.delete(id)
        clearTimeout(entry.timer)
        if (entry.timedOut) entry.onLate?.({ error })
        else reject(error)
      })
    })
  }

  /** 关 stdin：引擎会等在途请求完成后自己退出 */
  close(): void {
    if (!this.closed) this.proc.stdin?.end()
  }

  kill(): void {
    if (!this.closed) this.proc.kill()
  }
}
