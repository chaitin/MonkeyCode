import type { Stream } from '@agentclientprotocol/sdk'

// ACP over WebSocket：本机 HTTP 面（http/server.ts）接受的连接。一帧一条 JSON-RPC 文本消息，二进制帧忽略；
// 解析不了的帧回 Parse error，不是对象的回 Invalid Request，与 SDK 的 ndJsonStream 一致。
// 任一端结束流都关掉 socket，socket 断开也结束读取。用鸭子类型描述 socket，与 message-port.ts 一样不绑定实现。

const OPEN = 1

export interface SocketLike {
  readonly readyState: number
  send(data: string): void
  close(): void
  on(event: 'message', listener: (data: unknown, isBinary: boolean) => void): unknown
  on(event: 'close', listener: () => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
}

const protocolError = (code: number, message: string) => JSON.stringify({ jsonrpc: '2.0', id: null, error: { code, message } })

export function webSocketStream(socket: SocketLike): Stream {
  let ended = false
  let controller!: ReadableStreamDefaultController<unknown>
  const end = (error?: Error) => {
    if (ended) return
    ended = true
    try {
      if (error) controller.error(error)
      else controller.close()
    } catch {
      // 读取方已经取消
    }
  }
  const close = () => {
    end()
    socket.close()
  }
  const readable = new ReadableStream({
    start(target) {
      controller = target
      socket.on('message', (data, isBinary) => {
        if (ended || isBinary) return
        let value: unknown
        try {
          value = JSON.parse(Buffer.isBuffer(data) ? data.toString('utf8') : String(data))
        } catch {
          socket.send(protocolError(-32700, 'Parse error'))
          return
        }
        if (typeof value !== 'object' || value === null) socket.send(protocolError(-32600, 'Invalid Request'))
        else controller.enqueue(value)
      })
      socket.on('close', () => end())
      socket.on('error', (error) => end(error))
    },
    cancel: close,
  })
  const writable = new WritableStream({
    write(message) {
      if (ended || socket.readyState !== OPEN) throw new Error('acp websocket closed')
      socket.send(JSON.stringify(message))
    },
    close,
    abort: close,
  })
  return { readable, writable } as Stream
}
