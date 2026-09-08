import type { Stream } from '@agentclientprotocol/sdk'

// 给 React 和浏览器留出处理机会，避免 SDK 在同一串微任务里耗尽积压消息。
const MAX_READ_BATCH = 16

/** 把浏览器的 MessagePort 变成 ACP 的 Stream：消息就是结构化对象，不经过 NDJSON */
export function portStream(port: MessagePort): Stream {
  const pending: unknown[] = []
  const tasks = new MessageChannel()
  let stopped = false
  let wake: (() => void) | undefined
  let resume: (() => void) | undefined
  let controller: ReadableStreamDefaultController<unknown>

  tasks.port1.onmessage = () => {
    const resolve = resume
    resume = undefined
    resolve?.()
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    pending.length = 0
    port.onmessage = null
    port.onmessageerror = null
    port.close()
    tasks.port1.close()
    tasks.port2.close()
    wake?.()
    resume?.()
    wake = resume = undefined
  }

  const readable = new ReadableStream({
    start(target) {
      controller = target
      port.onmessage = (e) => {
        pending.push(e.data)
        const resolve = wake
        wake = undefined
        resolve?.()
      }
      port.onmessageerror = () => {
        controller.error(new Error('acp port message error'))
        stop()
      }
      port.start()
    },
    async pull() {
      if (!pending.length && !stopped) await new Promise<void>((resolve) => { wake = resolve })
      if (stopped) return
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
      if (stopped) throw new Error('acp port closed')
      port.postMessage(message)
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
