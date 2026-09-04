import type { Stream } from '@agentclientprotocol/sdk'

/** 把浏览器的 MessagePort 变成 ACP 的 Stream：消息就是结构化对象，不经过 NDJSON */
export function portStream(port: MessagePort): Stream {
  const readable = new ReadableStream({
    start(controller) {
      port.onmessage = (e) => controller.enqueue(e.data)
      port.onmessageerror = () => controller.error(new Error('acp port message error'))
      port.start()
    },
    cancel() {
      port.close()
    },
  })
  const writable = new WritableStream({
    write(message) {
      port.postMessage(message)
    },
    close() {
      port.close()
    },
  })
  return { readable, writable } as Stream
}
