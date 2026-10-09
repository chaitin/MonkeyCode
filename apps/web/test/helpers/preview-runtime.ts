/**
 * [INPUT]: 依赖运行时端点协议与浏览器 WebSocket、Fetch、ReadableStream。
 * [OUTPUT]: 提供 ACP 和 MCP 预览替身，支持请求应答与能力通知。
 * [POS]: 可视化验收的传输夹具；只截获指定预览端点，不连接真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { RUNTIME_ACP_SUBPROTOCOL, runtimeCapabilityUrl, type RuntimeEndpoint } from '@monkeyai/protocol'

// 交互验收夹具用的假运行时：页面经 WebSocket 连 /acp，这里换掉页面里的 WebSocket，按 handle 应答 JSON-RPC 请求。

export const PREVIEW_ENDPOINT: RuntimeEndpoint = { httpBase: 'http://127.0.0.1:1', token: 'preview' }

type Handler = ((event: { data?: string }) => void) | null

export function installPreviewRuntime(handle: (request: { method: string; params: any }) => unknown): { notify(method: string, params: unknown): void } {
  const sockets = new Set<PreviewSocket>()
  class PreviewSocket {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3
    readyState = PreviewSocket.CONNECTING
    protocol = ''
    onopen: Handler = null
    onmessage: Handler = null
    onclose: Handler = null
    onerror: Handler = null
    constructor() {
      sockets.add(this)
      setTimeout(() => {
        this.readyState = PreviewSocket.OPEN
        this.protocol = RUNTIME_ACP_SUBPROTOCOL
        this.onopen?.({})
      })
    }
    send(text: string) {
      const request = JSON.parse(text)
      if (request.id === undefined || request.id === null) return
      void Promise.resolve(handle(request)).then(result => this.deliver({ jsonrpc: '2.0', id: request.id, result }))
    }
    deliver(message: unknown) {
      setTimeout(() => this.onmessage?.({ data: JSON.stringify(message) }))
    }
    close() {
      this.readyState = PreviewSocket.CLOSED
      sockets.delete(this)
    }
  }
  globalThis.WebSocket = PreviewSocket as unknown as typeof WebSocket
  return { notify: (method, params) => { for (const socket of sockets) socket.deliver({ jsonrpc: '2.0', method, params }) } }
}

/** 预览页经真实 MCP 客户端读取夹具；通知使用 Streamable HTTP 的 SSE 流。 */
export function installPreviewCapability(server: string, call: (name: string, args: Record<string, unknown>) => unknown) {
  const endpoint = runtimeCapabilityUrl(PREVIEW_ENDPOINT, server)
  const originalFetch = globalThis.fetch.bind(globalThis)
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const encoder = new TextEncoder()
  globalThis.fetch = async (input, options) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url !== endpoint) return originalFetch(input, options)
    const request = new Request(input, options)
    if (request.method === 'GET') {
      let stream: ReadableStreamDefaultController<Uint8Array>
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller
          streams.add(controller)
          request.signal.addEventListener('abort', () => { if (streams.delete(controller)) controller.close() }, { once: true })
        },
        cancel() { streams.delete(stream) },
      }), { headers: { 'Content-Type': 'text/event-stream' } })
    }
    if (request.method !== 'POST') return new Response(null, { status: 405 })
    const message = await request.json() as { id?: string | number; method: string; params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown> } }
    if (message.id === undefined) return new Response(null, { status: 202 })
    let result: unknown
    if (message.method === 'initialize') result = { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'preview', version: '1' } }
    else if (message.method === 'tools/call') {
      const value = await call(message.params?.name ?? '', message.params?.arguments ?? {})
      result = { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: { result: value } }
    } else return Response.json({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } })
    return Response.json({ jsonrpc: '2.0', id: message.id, result })
  }
  return { notify(method: string, params: unknown) {
    const event = encoder.encode('data: ' + JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n\n')
    for (const stream of streams) stream.enqueue(event)
  } }
}
