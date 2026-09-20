import { createServer, type Server as HttpServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { BROWSER_TOOLS } from '@monkeyai/protocol/browser'

export interface BrowserMcpHandler {
  authenticate(token: string): boolean
  call(name: string, args: unknown, meta: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult>
}
export function sameBrowserToken(actual: string, expected: string): boolean {
  const a = Buffer.from(actual), b = Buffer.from(expected)
  return a.length === b.length && a.length >= 32 && timingSafeEqual(a, b)
}
export class BrowserMcpServer {
  private server: HttpServer | null = null
  private active = new Set<Server>()
  private handler: BrowserMcpHandler
  endpoint = ''
  constructor(handler: BrowserMcpHandler) { this.handler = handler }
  async start(): Promise<string> {
    if (this.server) return this.endpoint
    const server = this.server = createServer((req, res) => {
      void (async () => {
        const address = server.address()
        const host = typeof address === 'object' && address ? `127.0.0.1:${address.port}` : ''
        if (req.headers.host !== host || req.headers.origin !== undefined || req.url !== '/mcp/browser') { res.writeHead(403).end(); return }
        const auth = req.headers.authorization
        if (!auth?.startsWith('Bearer ') || auth.length > 1024 || !this.handler.authenticate(auth.slice(7))) { res.writeHead(401).end(); return }
        if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return }
        if (!req.headers['content-type']?.startsWith('application/json')) { res.writeHead(415).end(); return }
        let bytes = 0
        const chunks: Buffer[] = []
        for await (const chunk of req) {
          bytes += (chunk as Buffer).length
          if (bytes > 128 * 1024) { res.writeHead(413).end(); return }
          chunks.push(chunk as Buffer)
        }
        let body: unknown
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { res.writeHead(400).end(); return }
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
    return this.endpoint
  }
  async close(): Promise<void> {
    const server = this.server; this.server = null
    await Promise.allSettled([...this.active].map(mcp => mcp.close()))
    this.active.clear()
    if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
  }
}
