/**
 * [INPUT]: 依赖 Node HTTP 服务与测试指定的 MCP 工具名。
 * [OUTPUT]: 提供隔离的 MCP 服务、请求记录与关闭入口。
 * [POS]: 契约测试的 MCP 替身；初始化和发现不执行工具，调用回显参数。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

// 能力进程那一侧的 MCP 服务替身：回环地址上的无状态 Streamable HTTP，应答一律是 JSON。
// 只实现 initialize、tools/list 和 tools/call（echo 回参数）；每个请求记下路径、要紧的请求头和 JSON-RPC 方法，
// 用来核对 /cap 代理转发了什么、挡掉了什么。

export interface McpRequest {
  path: string
  method: string | null
  headers: Record<string, string>
  params: unknown
}

/** 记录这些请求头：能力登记的、MCP 协议的，以及不该被转发过来的 */
const RECORDED_HEADERS = ['authorization', 'x-capability-secret', 'x-monkeyai-session-id', 'mcp-protocol-version', 'mcp-session-id', 'origin', 'cookie', 'content-type']

export interface McpServer {
  base: string
  requests: McpRequest[]
  close(): Promise<void>
}

export async function startMcpServer(tools: string[]): Promise<McpServer> {
  const requests: McpRequest[] = []
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const message = body ? JSON.parse(body) as { id?: number | string; method?: string; params?: Record<string, unknown> } : {}
    const headers: Record<string, string> = {}
    for (const name of RECORDED_HEADERS) if (typeof request.headers[name] === 'string') headers[name] = request.headers[name] as string
    requests.push({ path: request.url ?? '/', method: message.method ?? null, headers, params: message.params ?? null })
    if (message.id === undefined) return response.writeHead(202).end()
    const reply = (result: unknown) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
    if (message.method === 'initialize') return reply({ protocolVersion: (message.params?.protocolVersion as string | undefined) ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'contract-capability', version: '1.0.0' } })
    if (message.method === 'tools/list') return reply({ tools: tools.map((name) => ({ name, description: `${name} tool`, inputSchema: { type: 'object' } })) })
    if (message.method === 'tools/call') return reply({ content: [{ type: 'text', text: JSON.stringify({ result: message.params?.arguments ?? {} }) }], structuredContent: { result: message.params?.arguments ?? {} } })
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }))
  }
  const server = createServer((request, response) => void handle(request, response).catch(() => response.destroy()))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    base: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    requests,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    }),
  }
}
