import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js'

// 给界面用的 MCP 端点：界面经 runtime 的 /cap 转发连进来，每个客户端一个 MCP 会话，能经 SSE 收通知。
// 只管 MCP 协议本身；地址、Host 与凭据由外层的 HTTP 服务器检查。

const MAX_SESSIONS = 16

export interface UiMcpOptions {
  name: string
  version: string
  tools: Tool[]
  call(name: string, args: Record<string, unknown>): Promise<CallToolResult>
}

export class UiMcpEndpoint {
  private readonly options: UiMcpOptions
  private readonly sessions = new Map<string, { server: Server; transport: StreamableHTTPServerTransport }>()

  constructor(options: UiMcpOptions) {
    this.options = options
  }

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
    const server = new Server({ name: this.options.name, version: this.options.version }, { capabilities: { tools: {} } })
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: this.options.tools }))
    server.setRequestHandler(CallToolRequestSchema, (request) => this.options.call(request.params.name, request.params.arguments ?? {}))
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
      onsessioninitialized: (sessionId) => { this.sessions.set(sessionId, { server, transport }) },
    })
    transport.onclose = () => { if (transport.sessionId) this.sessions.delete(transport.sessionId) }
    await server.connect(transport)
    await transport.handleRequest(req, res, body)
  }

  /** 推给所有连着的界面 */
  notify(method: string, params: Record<string, unknown>): void {
    for (const { server } of this.sessions.values()) void server.notification({ method, params }).catch(() => {})
  }

  async close(): Promise<void> {
    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.allSettled(sessions.map(({ transport }) => transport.close()))
  }
}

/** 工具结果：结构化内容给程序读，文本给人看 */
export function structuredResult(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: { result: value } }
}

export interface LoopbackMcpOptions {
  name: string
  path: string
  tools: Tool[]
  /** 每次请求都核对，凭据可以随时轮换 */
  authenticate(token: string): boolean
  call(name: string, args: Record<string, unknown>): Promise<CallToolResult>
  maxBodyBytes?: number
}

/** 只监听回环地址的无会话 MCP 服务：能力给 runtime /cap 转发或给引擎调用。拒绝带 Origin 的请求（浏览器页面不能直连） */
export async function startLoopbackMcp(options: LoopbackMcpOptions): Promise<{ url: string; close(): Promise<void> }> {
  const limit = options.maxBodyBytes ?? 4 * 1024 * 1024
  const server = createServer((req, res) => {
    void (async () => {
      const address = server.address()
      const host = typeof address === 'object' && address ? `127.0.0.1:${address.port}` : ''
      if (req.headers.host !== host || req.headers.origin !== undefined || req.url !== options.path) { res.writeHead(403).end(); return }
      const auth = req.headers.authorization
      if (!auth?.startsWith('Bearer ') || auth.length > 1024 || !options.authenticate(auth.slice(7))) { res.writeHead(401).end(); return }
      if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return }
      let bytes = 0
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        bytes += (chunk as Buffer).length
        if (bytes > limit) { res.writeHead(413).end(); return }
        chunks.push(chunk as Buffer)
      }
      let body: unknown
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { res.writeHead(400).end(); return }
      const mcp = new Server({ name: options.name, version: '1.0.0' }, { capabilities: { tools: {} } })
      mcp.setRequestHandler(ListToolsRequestSchema, () => ({ tools: options.tools }))
      mcp.setRequestHandler(CallToolRequestSchema, (request) => options.call(request.params.name, request.params.arguments ?? {}))
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      res.once('close', () => { void mcp.close().catch(() => {}) })
      await mcp.connect(transport)
      await transport.handleRequest(req, res, body)
    })().catch(() => { if (!res.headersSent) res.writeHead(500).end(); else res.end() })
  })
  server.requestTimeout = 60_000
  server.headersTimeout = 5000
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() }) })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error(`${options.name} could not bind`)
  return {
    url: `http://127.0.0.1:${address.port}${options.path}`,
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}
