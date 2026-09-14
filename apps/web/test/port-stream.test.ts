import { test } from 'node:test'
import assert from 'node:assert/strict'
import { portStream } from '../src/services/acp/port-stream.ts'

function fixture() {
  const sent: unknown[] = []
  const port = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    onmessageerror: null as (() => void) | null,
    closed: false,
    start() {},
    close() { this.closed = true },
    postMessage(message: unknown) { sent.push(message) },
  }
  const stream = portStream(port as unknown as MessagePort)
  return { port, stream, sent, receive: (data: unknown) => port.onmessage?.({ data } as MessageEvent) }
}

test('queued ACP messages yield between bounded batches without reordering or losing data', async () => {
  const NativeMessageChannel = globalThis.MessageChannel
  let task = 0
  // 记录真实 MessageChannel 任务，验证读取积压消息时确实离开了当前微任务链。
  globalThis.MessageChannel = class extends NativeMessageChannel {
    constructor() {
      super()
      this.port1.addEventListener('message', () => { task++ })
    }
  }
  const f = fixture()
  const reader = f.stream.readable.getReader()
  try {
    const messages = Array.from({ length: 137 }, (_, index) => ({ jsonrpc: '2.0', method: 'session/update', params: { index, text: '片段 ' + index } }))
    for (const message of messages) f.receive(message)
    let previousTask = -1
    let consecutive = 0
    let maximum = 0
    for (const expected of messages) {
      const result = await reader.read()
      assert.equal(result.done, false)
      assert.deepEqual(result.value, expected)
      consecutive = task === previousTask ? consecutive + 1 : 1
      previousTask = task
      maximum = Math.max(maximum, consecutive)
    }
    assert.ok(task > 1, 'a backlog must not be consumed in one browser task')
    assert.ok(maximum < 50, 'yield before React reaches its nested update limit')
  } finally {
    await reader.cancel()
    globalThis.MessageChannel = NativeMessageChannel
  }
  assert.equal(f.port.closed, true)
})

test('ACP writes preserve message objects and closing the writer releases a waiting reader', async () => {
  const f = fixture()
  const reader = f.stream.readable.getReader()
  const writer = f.stream.writable.getWriter()
  const message = { jsonrpc: '2.0' as const, id: 7, method: 'session/prompt', params: { sessionId: 's' } }
  await writer.write(message)
  assert.deepEqual(f.sent, [message])
  const pending = reader.read()
  await writer.close()
  assert.deepEqual(await pending, { value: undefined, done: true })
  assert.equal(f.port.closed, true)
})

test('cancelling while a delivery is queued detaches the port and rejects later writes', async () => {
  const f = fixture()
  const reader = f.stream.readable.getReader()
  const pending = reader.read()
  f.receive({ jsonrpc: '2.0', method: 'session/update' })
  // 让 pull 排入任务，再在任务运行前取消。
  await Promise.resolve()
  await Promise.resolve()
  await reader.cancel()
  assert.deepEqual(await pending, { value: undefined, done: true })
  assert.equal(f.port.closed, true)
  assert.equal(f.port.onmessage, null)
  assert.equal(f.port.onmessageerror, null)
  // @ts-expect-error 故意写入不合法的消息，只关心通道已关闭的拒绝
  await assert.rejects(f.stream.writable.getWriter().write({}), /acp port closed/)
})

test('a malformed port message fails a waiting read and cleans up the transport', async () => {
  const f = fixture()
  const reader = f.stream.readable.getReader()
  const failed = assert.rejects(reader.read(), /acp port message error/)
  f.port.onmessageerror?.()
  await failed
  assert.equal(f.port.closed, true)
  assert.equal(f.port.onmessage, null)
})
