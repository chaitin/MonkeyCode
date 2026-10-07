import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, STATUS_CODES, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import type { Stream } from '@agentclientprotocol/sdk'
import { RUNTIME_ACP_PATH, RUNTIME_ACP_SUBPROTOCOL, RUNTIME_TOKEN_SUBPROTOCOL_PREFIX } from '@monkeyai/protocol'
import { WebSocketServer } from 'ws'
import { webSocketStream } from '../acp/websocket.ts'
import { proxyCapability, type CapabilityTarget } from './capability-proxy.ts'

// runtime 的本机 HTTP 面（docs/RUNTIME-ARCHITECTURE.md 第 3 节）：/acp、/cap/<server>/mcp、/files/<grant>/<path>、/health。
// 只监听 127.0.0.1，端口由系统分配，每次启动换一个 32 字节的 token。每个请求先过三道检查：
//   Host 必须是 127.0.0.1:<port>，挡住 DNS rebinding；
//   带 Origin 的必须在白名单里，挡住网页发起的跨站请求；没有 Origin 的是本机的非浏览器客户端；
//   token：HTTP 请求放 Authorization: Bearer，WebSocket 握手放子协议，因为浏览器的 WebSocket 不能带自定义头。
// 页面的 fetch 是跨源请求：白名单来源拿到 CORS 头；预检请求不带 token，只过前两道检查。
// /files 的地址要放进 <img> 与预览窗口，授权是路径里的签名（http/files.ts），不要主 token。

/** 单帧上限。MessagePort 没有上限，这里只防失控的客户端：要盖住经 ACP 以 data URL 回传的最大画布预览截图（16384² 的 JPEG） */
const MAX_FRAME_BYTES = 256 * 1024 * 1024

export interface RuntimeHttpOptions {
  /** 放行的页面来源，如 app://monkeyai */
  origins: readonly string[]
  /** 通过检查的 /acp 连接 */
  acp(stream: Stream): void
  log?(line: string): void
  /** 测试用；默认 MAX_FRAME_BYTES */
  maxFrameBytes?: number
  /** /cap/<server>/mcp 的转发目标；没有注册这个服务时返回 undefined */
  capability?(server: string): CapabilityTarget | undefined
  /** /files/<grant>/<path>：签名在 grant 里，由 http/files.ts 校验 */
  files?(request: IncomingMessage, response: ServerResponse, grant: string, path: string): void
}

const CAP_PATH = /^\/cap\/([^/]+)\/mcp$/
const FILES_PATH = /^\/files\/([^/]+)\/(.+)$/
const CORS_ALLOW_HEADERS = 'authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id'
const CORS_EXPOSE_HEADERS = 'mcp-session-id, mcp-protocol-version, www-authenticate'

export interface RuntimeHttpServer {
  readonly port: number
  readonly token: string
  /** 停止接受连接并立即断开已有连接；关停流程不能被不回应的对端拖住 */
  close(): Promise<void>
}

export async function startHttpServer(options: RuntimeHttpOptions): Promise<RuntimeHttpServer> {
  const token = randomBytes(32).toString('base64url')
  const origins = new Set(options.origins)
  let host = ''
  // 子协议里带着 token，服务端只回选协议名，token 不会出现在响应里
  const sockets = new WebSocketServer({ noServer: true, maxPayload: options.maxFrameBytes ?? MAX_FRAME_BYTES, handleProtocols: () => RUNTIME_ACP_SUBPROTOCOL })

  /** Host 与 Origin 两道检查；通过返回 0，否则返回状态码 */
  const screen = (request: IncomingMessage): number => {
    if (request.headers.host !== host) return 403
    const origin = request.headers.origin
    return origin === undefined || origins.has(origin) ? 0 : 403
  }
  const subprotocolToken = (request: IncomingMessage): boolean => {
    const offered = (request.headers['sec-websocket-protocol'] ?? '').split(',').map((value) => value.trim())
    const presented = offered.find((value) => value.startsWith(RUNTIME_TOKEN_SUBPROTOCOL_PREFIX))?.slice(RUNTIME_TOKEN_SUBPROTOCOL_PREFIX.length)
    return offered.includes(RUNTIME_ACP_SUBPROTOCOL) && matches(presented, token)
  }

  const server = createServer((request, response) => {
    const screened = screen(request)
    if (screened) return reply(response, screened)
    const origin = request.headers.origin
    if (origin) {
      response.setHeader('access-control-allow-origin', origin)
      response.setHeader('access-control-expose-headers', CORS_EXPOSE_HEADERS)
      response.setHeader('vary', 'Origin')
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, { 'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS', 'access-control-allow-headers': CORS_ALLOW_HEADERS, 'access-control-max-age': '600' })
      return response.end()
    }
    const path = new URL(request.url ?? '/', 'http://runtime.invalid').pathname
    const file = FILES_PATH.exec(path)
    if (file && options.files) return options.files(request, response, file[1], file[2])
    if (!matches(bearer(request.headers.authorization), token)) return reply(response, 401)
    if (request.method === 'GET' && path === '/health') return reply(response, 200, { status: 'ok' })
    const cap = CAP_PATH.exec(path)
    if (cap) {
      let name: string
      try { name = decodeURIComponent(cap[1]) } catch { return reply(response, 404) }
      const target = options.capability?.(name)
      return target ? proxyCapability(request, response, target) : reply(response, 404)
    }
    reply(response, 404)
  })
  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Node 交出 socket 前摘掉了自己的 error 监听；ws 接手之前对端断开，不能变成未捕获异常
    socket.on('error', () => {})
    const status = screen(request) || (subprotocolToken(request) ? 0 : 401) || (request.url === RUNTIME_ACP_PATH ? 0 : 404)
    if (status) return refuse(socket, status)
    sockets.handleUpgrade(request, socket, head, (ws) => options.acp(webSocketStream(ws)))
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  // 监听之后的错误（例如 accept 时文件句柄耗尽）只记一笔，不能变成未捕获异常把 runtime 带走
  server.on('error', (error) => options.log?.(`http server error: ${error.message}`))
  const { port } = server.address() as AddressInfo
  host = `127.0.0.1:${port}`
  let closing: Promise<void> | undefined
  return {
    port,
    token,
    close: () =>
      (closing ??= new Promise((resolve) => {
        server.close(() => resolve())
        for (const client of sockets.clients) client.terminate()
        sockets.close()
        server.closeAllConnections()
      })),
  }
}

/** token 长度固定且公开，只需保证内容比较是常量时间 */
function matches(value: string | undefined, token: string): boolean {
  if (value === undefined) return false
  const presented = Buffer.from(value)
  const expected = Buffer.from(token)
  return presented.length === expected.length && timingSafeEqual(presented, expected)
}

function bearer(header: string | undefined): string | undefined {
  return header?.match(/^Bearer\s+(\S+)$/i)?.[1]
}

const ERRORS: Record<number, string> = { 401: 'unauthorized', 403: 'forbidden', 404: 'not_found' }

function reply(response: ServerResponse, status: number, body: unknown = { error: ERRORS[status] }): void {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...(status === 401 ? { 'www-authenticate': 'Bearer' } : {}) })
  response.end(JSON.stringify(body))
}

/** 拒绝 WebSocket 握手：写完响应再关，与 ws 自己的 abortHandshake 一致 */
function refuse(socket: Duplex, status: number): void {
  socket.once('finish', () => socket.destroy())
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}
