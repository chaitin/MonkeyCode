/**
 * [INPUT]: 依赖消息通道事件与 ACP 流类型。
 * [OUTPUT]: 提供分批让出浏览器调度的消息流。
 * [POS]: WebSocket 到 ACP 的队列边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Stream } from '@agentclientprotocol/sdk'

// 把一条消息通道（WebSocket）变成 ACP 的 Stream，消息就是 JSON-RPC 对象，不经过 NDJSON。
// 给 React 和浏览器留出处理机会，避免 SDK 在同一串微任务里耗尽积压消息。
const MAX_READ_BATCH = 16

export interface ChannelEvents {
  message(data: unknown): void
  /** 对端关闭：已收到的消息读完再结束读取 */
  end(): void
  /** 通道损坏：读取立即失败，未读的消息丢弃 */
  error(error: Error): void
}

export interface Channel {
  start(events: ChannelEvents): void
  send(message: unknown): void
  /** 本端结束：解除监听并释放底层通道 */
  close(): void
}

export function channelStream(channel: Channel, closedMessage: string): Stream {
  const pending: unknown[] = []
  const tasks = new MessageChannel()
  let ended = false
  let stopped = false
  let wake: (() => void) | undefined
  let resume: (() => void) | undefined
  let controller: ReadableStreamDefaultController<unknown>

  const notify = () => {
    const resolve = wake
    wake = undefined
    resolve?.()
  }
  tasks.port1.onmessage = () => {
    const resolve = resume
    resume = undefined
    resolve?.()
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    pending.length = 0
    channel.close()
    tasks.port1.close()
    tasks.port2.close()
    wake?.()
    resume?.()
    wake = resume = undefined
  }

  const readable = new ReadableStream({
    start(target) {
      controller = target
      channel.start({
        message(data) {
          if (stopped || ended) return
          pending.push(data)
          notify()
        },
        end() {
          ended = true
          notify()
        },
        error(error) {
          if (stopped) return
          controller.error(error)
          stop()
        },
      })
    },
    async pull() {
      if (!pending.length && !ended && !stopped) await new Promise<void>((resolve) => { wake = resolve })
      if (stopped) return
      if (!pending.length) {
        controller.close()
        stop()
        return
      }
      // MessageChannel 让出一个浏览器任务；后台窗口也能继续读取，不依赖动画帧或定时器。
      await new Promise<void>((resolve) => {
        resume = resolve
        tasks.port2.postMessage(null)
      })
      if (stopped) return
      for (const message of pending.splice(0, MAX_READ_BATCH)) controller.enqueue(message)
    },
    cancel: stop,
  })
  const writable = new WritableStream({
    write(message) {
      if (stopped) throw new Error(closedMessage)
      // 对端已关闭：写不出去，但不能打断还在读的积压消息，丢掉即可，在途请求会随连接关闭失败
      if (ended) return
      channel.send(message)
    },
    close() {
      if (!stopped) controller.close()
      stop()
    },
    abort(reason) {
      if (!stopped) controller.error(reason)
      stop()
    },
  })
  return { readable, writable } as Stream
}
