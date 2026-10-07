import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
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
