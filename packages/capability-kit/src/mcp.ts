/**
 * [INPUT]: 依赖 Node HTTP、MCP SDK 与调用方工具定义。
 * [OUTPUT]: 提供回环 MCP 服务、会话端点和显式启用的有界二进制上传，统一校验来源与凭据；仅远程会话按已观察业务会话过滤通知。
 * [POS]: 能力进程的 MCP 边界；每次请求校验回环来源与 bearer。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js'

// 能力进程的 MCP 服务：只监听回环地址，每个请求核对 bearer；同一个端口上按路径挂几种服务。
//   无会话的服务给引擎用：每个请求一个 Server，会话由请求头 X-MonkeyAI-Session-ID 区分。
//   有会话的服务给界面用（经 runtime 的 /cap 转发）：每个客户端一个 MCP 会话，能经 SSE 收通知与进度。

const MAX_SESSIONS = 16

export interface ToolContext {
  /** 请求头（小写键）；无会话服务据此知道请求属于哪个会话 */
  headers: IncomingHttpHeaders
  meta?: Record<string, unknown>
  signal: AbortSignal
  /** 发 MCP 进度通知；客户端没要进度时什么也不做 */
  progress(progress: number, total?: number, message?: string): Promise<void>
}

export type ToolHandler = (name: string, args: Record<string, unknown>, context: ToolContext) => Promise<CallToolResult>

export interface McpServiceOptions {
  name: string
  version: string
  tools: Tool[]
  call: ToolHandler
}

/** 界面与其它能力调的工具结果：结构化内容包在 result 里（值可以不是对象），文本是同一份 JSON */
export function structuredResult(value: unknown): CallToolResult {
  const structured = { result: value }
  return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured }
}

/**
 * 引擎调的工具结果：结构化内容就是结果对象本身，文本是同一份 JSON，模型看到的也是它。
 * 引擎核对两者一致（OhMyAgent internal/mcp/client.go），对不上整次调用按协议错误失败
 */
export function agentResult(value: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value }
}

function mcpServer(options: McpServiceOptions, headers: () => IncomingHttpHeaders): Server {
  const server = new Server({ name: options.name, version: options.version }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: options.tools }))
  server.setRequestHandler(CallToolRequestSchema, (request, extra) => {
    const token = request.params._meta?.progressToken
    return options.call(request.params.name, request.params.arguments ?? {}, {
      headers: headers(),
      meta: request.params._meta,
      signal: extra.signal,
      progress: async (progress, total, message) => {
        if (token === undefined) return
        await extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress, ...(total === undefined ? {} : { total }), ...(message ? { message } : {}) } }).catch(() => {})
      },
    })
  })
  return server
}

export type McpRoute = (req: IncomingMessage, res: ServerResponse, body: unknown) => Promise<void>

/** 无会话的服务：每个 POST 一个 Server，处理完就关 */
export function statelessMcp(options: McpServiceOptions & { json?: boolean }): McpRoute {
  return async (req, res, body) => {
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return }
    const server = mcpServer(options, () => req.headers)
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: options.json ?? true })
    res.once('close', () => { void server.close().catch(() => {}) })
    await server.connect(transport)
    await transport.handleRequest(req, res, body)
  }
}

/** 有会话的服务：每个客户端一个 MCP 会话，能推通知；json 为 false 时工具调用的应答走 SSE，进度通知随之送达 */
export class UiMcpEndpoint {
  private readonly options: McpServiceOptions & { json?: boolean }
  private readonly sessions = new Map<string, { server: Server; transport: StreamableHTTPServerTransport; observed: Set<string> | null }>()

  constructor(options: McpServiceOptions & { json?: boolean }) {
    this.options = options
  }

  readonly route: McpRoute = (req, res, body) => this.handle(req, res, body)

  async handle(req: IncomingMessage, res: ServerResponse, body?: unknown): Promise<void> {
    const id = req.headers['mcp-session-id']
    if (typeof id === 'string') {
      const session = this.sessions.get(id)
      if (!session) { res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null })); return }
      await session.transport.handleRequest(req, res, body)
      return
    }
    if (req.method !== 'POST') { res.writeHead(400).end(); return }
    // 界面重连会开新会话；旧会话的通知流断了也不一定收到 DELETE，按先来后到淘汰
    if (this.sessions.size >= MAX_SESSIONS) {
      const [oldest] = this.sessions.keys()
      await this.sessions.get(oldest)?.transport.close().catch(() => {})
      this.sessions.delete(oldest)
    }
    // 界面的工具在参数里带会话，不看请求头
    const headers = req.headers
    const observed = headers['x-monkeyai-remote'] === '1' ? new Set<string>() : null
    const server = mcpServer({ ...this.options, call: async (name, args, context) => {
      const sessionId = args.sessionId ?? args.session_id
      if (observed && typeof sessionId === 'string') {
        observed.delete(sessionId)
        observed.add(sessionId)
        if (observed.size > 256) observed.delete(observed.values().next().value!)
      }
      return this.options.call(name, args, context)
    } }, () => headers)
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: this.options.json ?? true,
      onsessioninitialized: (sessionId) => { this.sessions.set(sessionId, { server, transport, observed }) },
    })
    transport.onclose = () => { if (transport.sessionId) this.sessions.delete(transport.sessionId) }
    await server.connect(transport)
    await transport.handleRequest(req, res, body)
  }

  /** 推给所有连着的界面 */
  notify(method: string, params: Record<string, unknown>): void {
    for (const { server, observed } of this.sessions.values()) {
      if (observed && typeof params.sessionId === 'string' && !observed.has(params.sessionId)) continue
      void server.notification({ method, params }).catch(() => {})
    }
  }

  async close(): Promise<void> {
    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.allSettled(sessions.map(({ transport }) => transport.close()))
  }
}

export interface LoopbackMcpOptions {
  name: string
  /** 路径 → 服务 */
  routes: Record<string, McpRoute>
  /** 每次请求都核对，凭据可以随时轮换 */
  authenticate(token: string): boolean
  maxBodyBytes?: number
  /** 仅显式登记的路径接受 application/octet-stream；不改变其他 MCP 请求的解析和大小限制。 */
  binaryRoutes?: Record<string, { maxBodyBytes: number; handle(req: IncomingMessage, res: ServerResponse, body: Buffer): Promise<void> }>
}

export interface LoopbackMcp {
  /** http://127.0.0.1:<port> */
  base: string
  url(path: string): string
  close(): Promise<void>
}

/** 只监听回环地址的 MCP 服务。拒绝带 Origin 的请求（浏览器页面不能直连，界面经 runtime 的 /cap 转发） */
export async function startLoopbackMcp(options: LoopbackMcpOptions): Promise<LoopbackMcp> {
  const limit = options.maxBodyBytes ?? 4 * 1024 * 1024
  const server = createServer((req, res) => {
    void (async () => {
      const address = server.address()
      const host = typeof address === 'object' && address ? `127.0.0.1:${address.port}` : ''
      const route = Object.hasOwn(options.routes, req.url ?? '') ? options.routes[req.url!] : undefined
      if (req.headers.host !== host || req.headers.origin !== undefined || !route) { res.writeHead(403).end(); return }
      const auth = req.headers.authorization
      if (!auth?.startsWith('Bearer ') || auth.length > 1024 || !options.authenticate(auth.slice(7))) { res.writeHead(401).end(); return }
      const binary = req.method === 'POST' && req.headers['content-type'] === 'application/octet-stream' ? options.binaryRoutes?.[req.url!] : undefined
      let body: unknown
      if (req.method === 'POST') {
        let bytes = 0
        const chunks: Buffer[] = []
        for await (const chunk of req) {
          bytes += (chunk as Buffer).length
          if (bytes > (binary?.maxBodyBytes ?? limit)) { res.writeHead(413).end(); return }
          chunks.push(chunk as Buffer)
        }
        if (binary) { await binary.handle(req, res, Buffer.concat(chunks)); return }
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { res.writeHead(400).end(); return }
      }
      await route(req, res, body)
    })().catch(() => { if (!res.headersSent) res.writeHead(500).end(); else res.end() })
  })
  server.headersTimeout = 5000
  // 媒体处理可能跑好几分钟；请求体收完就不再计时
  server.requestTimeout = 60_000
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() }) })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error(`${options.name} could not bind`)
  const base = `http://127.0.0.1:${address.port}`
  return {
    base,
    url: path => base + path,
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}
