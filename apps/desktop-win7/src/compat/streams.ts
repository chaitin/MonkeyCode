/**
 * [INPUT]: 依赖 Node Readable 与 Node 16 的 Web Streams。
 * [OUTPUT]: 提供 Node/Web 可读流的双向转换，传播背压、取消与错误。
 * [POS]: MCP HTTP 传输和 Electron 协议的流边界；只补缺失的标准库接口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Readable, type ReadableOptions } from 'node:stream'
import { ReadableStream } from 'node:stream/web'

export function readableToWeb(stream: Readable): ReadableStream<Uint8Array> {
  let settled = false
  let cleanup = () => {}
  return new ReadableStream({
    start(controller) {
      const fail = (error: Error) => { if (!settled) { settled = true; cleanup(); controller.error(error) } }
      const end = () => { if (!settled) { settled = true; cleanup(); controller.close() } }
      const close = () => { if (!settled) fail(new Error('Readable closed before completion')) }
      const data = (chunk: Buffer | string) => {
        if (settled) return
        controller.enqueue(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
        if ((controller.desiredSize ?? 0) <= 0) stream.pause()
      }
      cleanup = () => { stream.off('data', data); stream.off('end', end); stream.off('error', fail); stream.off('close', close) }
      stream.once('end', end)
      stream.once('error', fail)
      stream.once('close', close)
      stream.on('data', data)
    },
    pull() { stream.resume() },
    cancel(reason) {
      settled = true
      cleanup()
      stream.once('error', () => {})
      stream.destroy(reason instanceof Error ? reason : undefined)
    },
  })
}

export function readableFromWeb(stream: ReadableStream<Uint8Array>, options?: ReadableOptions): Readable {
  const reader = stream.getReader()
  let complete = false, released = false
  const release = () => { if (!released) { released = true; reader.releaseLock() } }
  async function* chunks() {
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) { complete = true; return }
        yield value
      }
    } finally {
      if (!complete && !released) await reader.cancel().catch(() => {})
      release()
    }
  }
  const result = Readable.from(chunks(), { objectMode: false, ...options })
  // destroy 也须唤醒仍在等待数据的 reader，不能等异步迭代器自行返回。
  const destroy = result._destroy.bind(result)
  result._destroy = (error, callback) => {
    if (!complete && !released) void reader.cancel(error).catch(() => {}).finally(release)
    destroy(error, callback)
  }
  return result
}
