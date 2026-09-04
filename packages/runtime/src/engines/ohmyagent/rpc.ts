import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { EventEmitter } from 'node:events'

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
    let msg: { id?: number | null; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string } }
    try {
      msg = JSON.parse(line)
    } catch {
      this.emit('stderr', `unparseable line: ${line.slice(0, 200)}`)
      return
    }
    if (msg.id !== undefined && msg.id !== null && msg.method === undefined) {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (msg.error) p.reject(new EngineRpcError(msg.error.code, msg.error.message))
      else p.resolve(msg.result)
      return
    }
    if (msg.method) this.emit('notification', msg.method, msg.params)
  }

  call<T = unknown>(method: string, params: unknown = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error('engine is not running'))
    return new Promise<T>((resolve, reject) => {
      const id = ++this.nextId
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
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
