import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'

// /cap/<server>/mcp：把本机客户端的 MCP 请求转给已注册能力的服务（docs/RUNTIME-ARCHITECTURE.md 第 3 节）。
// 请求头只转 MCP 需要的几项，runtime 的 token、页面的 Origin 与 Cookie 都不透传；换上能力登记的 headers。
// 响应按流转发：MCP 的 SSE 通知能一直推到客户端，客户端断开时上游也断开。

export interface CapabilityTarget {
  url: string
  headers?: Record<string, string>
}

const FORWARDED_REQUEST = ['accept', 'content-type', 'content-length', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id']
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'set-cookie'])

export function proxyCapability(request: IncomingMessage, response: ServerResponse, target: CapabilityTarget): void {
  const url = new URL(target.url)
  const headers: Record<string, string | string[]> = {}
  for (const name of FORWARDED_REQUEST) {
    const value = request.headers[name]
    if (value !== undefined) headers[name] = value
  }
  Object.assign(headers, target.headers, { host: url.host })
  const upstream = httpRequest({ hostname: url.hostname, port: url.port, path: url.pathname + url.search, method: request.method, headers }, (res) => {
    const forwarded: Record<string, string | string[]> = {}
    for (const [name, value] of Object.entries(res.headers)) if (value !== undefined && !HOP_BY_HOP.has(name)) forwarded[name] = value
    response.writeHead(res.statusCode ?? 502, forwarded)
    // SSE 要逐块送达，不能等缓冲区满
    response.flushHeaders()
    res.pipe(response)
    res.on('error', () => response.destroy())
  })
  upstream.on('error', () => {
    if (response.headersSent) response.destroy()
    else {
      response.writeHead(502, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.end(JSON.stringify({ error: 'capability_unreachable' }))
    }
  })
  response.on('close', () => upstream.destroy())
  request.pipe(upstream)
}
