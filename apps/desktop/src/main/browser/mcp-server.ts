/**
 * [INPUT]: 依赖浏览器工具处理器、MCP SDK 和回环 HTTP。
 * [OUTPUT]: 提供引擎与界面的独立 MCP 路由，校验 bearer 并限制请求大小，界面那条路可短暂接受上一代凭据。
 * [POS]: 浏览器能力的传输入口；拒绝页面直连，界面经 runtime 代理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createServer, type Server as HttpServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { BROWSER_MESSAGE_LIMIT, BROWSER_TOOLS } from '@monkeyai/protocol/browser'
import type { UiMcpEndpoint } from '@monkeyai/capability-kit'

export interface BrowserMcpHandler {
  /** 引擎那条路：只认当前凭据 */
  authenticate(token: string): boolean
  /**
   * 界面那条路（经 runtime 的 /cap 转发）：引擎重启换凭据后，runtime 要等能力重新注册一次才把清单换过来，
   * 这段时间转发过来的仍是上一代 bearer。省略时与引擎那条路一致。
   */
  authenticateUi?(token: string): boolean
  call(name: string, args: unknown, meta: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult>
}
export function sameBrowserToken(actual: string, expected: string): boolean {
  const a = Buffer.from(actual), b = Buffer.from(expected)
  return a.length === b.length && a.length >= 32 && timingSafeEqual(a, b)
}
// 同一个回环端口上两条路：/mcp/browser 给引擎（无会话，每次请求一个 MCP 实例），
// /mcp/browser-ui 给界面（经 runtime 的 /cap 转发，有会话，能推通知）。两条都要求同一把 bearer、不接受带 Origin 的请求。
export class BrowserMcpServer {
  private server: HttpServer | null = null
  private active = new Set<Server>()
  private handler: BrowserMcpHandler
  private ui: UiMcpEndpoint | null = null
  endpoint = ''
  uiEndpoint = ''
  constructor(handler: BrowserMcpHandler) { this.handler = handler }
  attachUi(endpoint: UiMcpEndpoint): void { this.ui = endpoint }
  async start(): Promise<string> {
    if (this.server) return this.endpoint
    const server = this.server = createServer((req, res) => {
      void (async () => {
        const address = server.address()
        const host = typeof address === 'object' && address ? `127.0.0.1:${address.port}` : ''
        const ui = req.url === '/mcp/browser-ui'
        if (req.headers.host !== host || req.headers.origin !== undefined || (req.url !== '/mcp/browser' && !ui)) { res.writeHead(403).end(); return }
        const auth = req.headers.authorization
        // 宽限只给界面：旧引擎还拿着上一代凭据，它那条路必须立刻失效
        const authenticate = ui ? (this.handler.authenticateUi ?? this.handler.authenticate) : this.handler.authenticate
        if (!auth?.startsWith('Bearer ') || auth.length > 1024 || !authenticate(auth.slice(7))) { res.writeHead(401).end(); return }
        if (ui && req.method !== 'POST') {
          if (!this.ui) { res.writeHead(404).end(); return }
          if (req.method !== 'GET' && req.method !== 'DELETE') { res.writeHead(405, { Allow: 'GET, POST, DELETE' }).end(); return }
          await this.ui.handle(req, res)
          return
        }
        if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return }
        if (!req.headers['content-type']?.startsWith('application/json')) { res.writeHead(415).end(); return }
        let bytes = 0
        const chunks: Buffer[] = []
        for await (const chunk of req) {
          bytes += (chunk as Buffer).length
          if (bytes > BROWSER_MESSAGE_LIMIT) { res.writeHead(413).end(); return }
          chunks.push(chunk as Buffer)
        }
        let body: unknown
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { res.writeHead(400).end(); return }
        if (ui) {
          if (!this.ui) { res.writeHead(404).end(); return }
          await this.ui.handle(req, res, body)
          return
        }
        const mcp = new Server({ name: 'monkeyai-browser', version: '1.0.0' }, { capabilities: { tools: {} } })
        this.active.add(mcp)
        const abort = new AbortController()
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
        mcp.setRequestHandler(ListToolsRequestSchema, () => ({ tools: BROWSER_TOOLS }))
        mcp.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
          // The bearer may be revoked while HTTP input is read or the MCP request is scheduled.
          if (!this.handler.authenticate(auth.slice(7))) throw new Error('Browser runtime expired')
          return this.handler.call(request.params.name, request.params.arguments ?? {}, request.params._meta ?? {}, AbortSignal.any([abort.signal, extra.signal]))
        })
        const cleanup = () => { abort.abort(); this.active.delete(mcp); void mcp.close().catch(() => {}) }
        res.once('close', cleanup)
        try { await mcp.connect(transport); await transport.handleRequest(req, res, body) } catch { if (!res.headersSent) res.writeHead(500).end(); else res.end(); cleanup() }
      })().catch(() => { if (!res.headersSent) res.writeHead(500).end(); else res.end() })
    })
    server.requestTimeout = 35_000; server.headersTimeout = 5000; server.maxConnections = 64
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() }) })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Browser MCP could not bind')
    this.endpoint = `http://127.0.0.1:${address.port}/mcp/browser`
    this.uiEndpoint = `http://127.0.0.1:${address.port}/mcp/browser-ui`
    return this.endpoint
  }
  async close(): Promise<void> {
    const server = this.server; this.server = null
    await this.ui?.close()
    await Promise.allSettled([...this.active].map(mcp => mcp.close()))
    this.active.clear()
    if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
  }
}
