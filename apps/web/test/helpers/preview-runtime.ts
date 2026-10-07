import { RUNTIME_ACP_SUBPROTOCOL, type RuntimeEndpoint } from '@monkeyai/protocol'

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
