/**
 * [INPUT]: 依赖 ws、runtime 端点协议和显式注入的请求应答器。
 * [OUTPUT]: 提供独立 JSON-RPC 测试客户端、原始收发记录与关闭通知。
 * [POS]: 契约测试的传输探针；不复用业务 ACP 客户端，可发送畸形请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { WebSocket } from 'ws'
import { runtimeAcpTarget, type RuntimeEndpoint } from '@monkeyai/protocol'

// 契约测试自己的 JSON-RPC 客户端：直接在 /acp 的 WebSocket 上收发，一帧一条消息，每帧都记下来。
// 不用 ACP SDK：契约要能发畸形请求、看到原始应答与错误对象，也不该依赖被测实现用的同一套库。

export interface RpcError {
  code: number
  message: string
  data?: unknown
}

export type Outcome = { result: unknown } | { error: RpcError }

export interface Frame {
  direction: 'out' | 'in'
  message: Record<string, unknown>
}

export interface WireOptions {
  /** 浏览器页面才带 Origin；main 与能力进程不带 */
  origin?: string
  /** 应答等多久，默认 15 秒 */
  timeoutMs?: number
}

type Handler = (params: Record<string, unknown>) => unknown | Promise<unknown>

export class Wire {
  readonly frames: Frame[] = []
  readonly closed: Promise<void>
  private readonly socket: WebSocket
  private readonly timeoutMs: number
  private nextId = 1
  private readonly pending = new Map<number, { resolve: (outcome: Outcome) => void; timer: ReturnType<typeof setTimeout> }>()
  private readonly handlers = new Map<string, Handler>()
  private readonly waiters = new Set<() => void>()

  private constructor(socket: WebSocket, timeoutMs: number) {
    this.socket = socket
    this.timeoutMs = timeoutMs
    socket.on('message', (data) => this.receive(String(data)))
    this.closed = new Promise((resolve) => socket.once('close', () => {
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer)
        entry.resolve({ error: { code: -32000, message: 'connection_closed' } })
        this.pending.delete(id)
      }
      resolve()
    }))
  }

  static async connect(endpoint: RuntimeEndpoint, options: WireOptions = {}): Promise<Wire> {
    const target = runtimeAcpTarget(endpoint)
    const socket = new WebSocket(target.url, target.protocols, options.origin ? { origin: options.origin } : {})
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve())
      socket.once('error', reject)
      socket.once('unexpected-response', (_request, response) => {
        response.resume()
        reject(new Error(`unexpected response ${response.statusCode}`))
      })
    })
    return new Wire(socket, options.timeoutMs ?? 15_000)
  }

  /** 处理 runtime 发来的请求；没登记的方法以 -32601 拒绝 */
  handle(method: string, handler: Handler): this {
    this.handlers.set(method, handler)
    return this
  }

  /** 发请求，拿到应答或错误对象，不抛 */
  call(method: string, params?: unknown): Promise<Outcome> {
    const id = this.nextId++
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve({ error: { code: -32000, message: `timeout waiting for ${method}` } })
      }, this.timeoutMs)
      this.pending.set(id, { resolve, timer })
      this.send({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })
    })
  }

  /** 发请求，错误时抛出 */
  async request<T = Record<string, unknown>>(method: string, params?: unknown): Promise<T> {
    const outcome = await this.call(method, params)
    if ('error' in outcome) throw Object.assign(new Error(`${method}: ${outcome.error.message}`), { rpc: outcome.error })
    return outcome.result as T
  }

  notify(method: string, params?: unknown): void {
    this.send({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })
  }

  /** 发一帧原始文本（畸形消息） */
  raw(text: string): void {
    this.frames.push({ direction: 'out', message: { raw: text } })
    this.socket.send(text)
  }

  /** 收到的通知（可按方法过滤），按到达顺序 */
  notifications(method?: string): Record<string, unknown>[] {
    return this.frames
      .filter((frame) => frame.direction === 'in' && frame.message.method !== undefined && frame.message.id === undefined && (!method || frame.message.method === method))
      .map((frame) => (frame.message.params ?? {}) as Record<string, unknown>)
  }

  /** 收到的请求（可按方法过滤） */
  requests(method?: string): Record<string, unknown>[] {
    return this.frames
      .filter((frame) => frame.direction === 'in' && frame.message.method !== undefined && frame.message.id !== undefined && (!method || frame.message.method === method))
      .map((frame) => (frame.message.params ?? {}) as Record<string, unknown>)
  }

  /**
   * 等到条件成立。每收到一帧检查一次，另按短间隔轮询：条件可能落在别的连接上
   * （两个客户端都收到审批）或进程外（引擎日志、runtime 状态），只靠本连接的帧会一直等下去。
   */
  async until(check: () => boolean, what: string, ms = 10_000): Promise<void> {
    if (check()) return
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const waiter = (): void => {
        if (settled || !check()) return
        settled = true
        clearTimeout(timer)
        clearInterval(poll)
        this.waiters.delete(waiter)
        resolve()
      }
      const timer = setTimeout(() => {
        settled = true
        clearInterval(poll)
        this.waiters.delete(waiter)
        reject(new Error('timed out waiting for ' + what))
      }, ms)
      const poll = setInterval(waiter, 20)
      this.waiters.add(waiter)
    })
  }

  async close(): Promise<void> {
    if (this.socket.readyState === WebSocket.CLOSED) return
    this.socket.close()
    await this.closed
  }

  private send(message: Record<string, unknown>): void {
    this.frames.push({ direction: 'out', message })
    this.socket.send(JSON.stringify(message))
  }

  private receive(text: string): void {
    let message: Record<string, unknown>
    try { message = JSON.parse(text) as Record<string, unknown> } catch { message = { unparseable: text } }
    this.frames.push({ direction: 'in', message })
    if (message.method === undefined && typeof message.id === 'number') {
      const entry = this.pending.get(message.id)
      if (entry) {
        clearTimeout(entry.timer)
        this.pending.delete(message.id)
        entry.resolve('error' in message ? { error: message.error as RpcError } : { result: message.result })
      }
    } else if (typeof message.method === 'string' && message.id !== undefined) {
      void this.answer(message.id, message.method, (message.params ?? {}) as Record<string, unknown>)
    }
    for (const waiter of [...this.waiters]) waiter()
  }

  private async answer(id: unknown, method: string, params: Record<string, unknown>): Promise<void> {
    const handler = this.handlers.get(method)
    if (!handler) {
      this.send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
      return
    }
    try {
      this.send({ jsonrpc: '2.0', id, result: (await handler(params)) ?? {} })
    } catch (error) {
      this.send({ jsonrpc: '2.0', id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } })
    }
  }
}
