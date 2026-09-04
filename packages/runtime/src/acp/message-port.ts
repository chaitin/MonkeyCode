import type { Stream } from '@agentclientprotocol/sdk'

// ACP over MessagePort：Electron 的 utilityProcess 从 parentPort 收到一个 MessagePortMain，
// 另一端在 renderer 手里。消息直接是结构化对象，不经过 NDJSON。
// 用鸭子类型描述端口，运行时不 import Electron。

export interface PortLike {
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown
  on(event: 'close', listener: () => void): unknown
  postMessage(message: unknown): void
  start?(): void
}

export function messagePortStream(port: PortLike): Stream {
  const readable = new ReadableStream({
    start(controller) {
      port.on('message', (e) => controller.enqueue(e.data as never))
      port.on('close', () => {
        try {
          controller.close()
        } catch {
          /* already closed */
        }
      })
      port.start?.()
    },
  })
  const writable = new WritableStream({
    write(message) {
      port.postMessage(message)
    },
  })
  return { readable, writable } as Stream
}
