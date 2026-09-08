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

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  sessionId?: string
  method: string
}

export interface SpawnOptions {
  bin: string
  args: string[]
  cwd?: string
  env: NodeJS.ProcessEnv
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
    this.proc.on('exit', (code) => {
      this.closed = true
      const err = new Error(`engine exited with code ${code}`)
      for (const p of this.pending.values()) p.reject(err)
      this.pending.clear()
      this.emit('exit', code)
    })
    this.proc.on('error', (err) => this.emit('stderr', `spawn error: ${err.message}`))
  }

  get pid(): number | undefined {
    return this.proc.pid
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
      if (!p) return
      this.pending.delete(Number(msg.id))
      if (p.sessionId) this.emit('exchange', { sessionId: p.sessionId, direction: 'in', message: msg, requestMethod: p.method })
      if (msg.error) p.reject(new EngineRpcError(msg.error.code, msg.error.message))
      else p.resolve(msg.result)
      return
    }
    if (msg.method) this.emit('notification', msg.method, msg.params, msg)
  }

  call<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.closed) return Promise.reject(new Error('engine is not running'))
    return new Promise<T>((resolve, reject) => {
      const id = ++this.nextId
      const message: EngineMessage = { jsonrpc: '2.0', id, method, params }
      // 同步观察者先持久化；失败时不能把未经记录的用户操作送往引擎。
      if (sessionId) this.emit('exchange', { sessionId, direction: 'out', message })
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, sessionId, method })
      this.proc.stdin!.write(JSON.stringify(message) + '\n')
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
