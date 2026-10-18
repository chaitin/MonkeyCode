/**
 * [INPUT]: 依赖实际 WebSocket 握手适配与受控网络事件。
 * [OUTPUT]: 验证业务子协议、握手期限、取消与 ACP 帧顺序。
 * [POS]: ACP 与终端共用的握手回归，防止终端被 ACP 常量误拒绝。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { RUNTIME_ACP_SUBPROTOCOL, TERMINAL_SUBPROTOCOL, runtimeAcpTarget, runtimeTerminalTarget } from '@monkeyai/protocol'
import { openWebSocket, webSocketStream } from '../src/services/acp/websocket-stream.ts'
import { installFakeWebSocket, type FakeWebSocket } from './helpers/fake-websocket.ts'

const target = { url: 'ws://127.0.0.1:52011/acp', protocols: [RUNTIME_ACP_SUBPROTOCOL, 'monkeyai.token.secret'] }

async function opened(t: TestContext, sockets: FakeWebSocket[]) {
  const opening = openWebSocket(target, new AbortController().signal)
  const socket = sockets.at(-1)!
  socket.open()
  await opening
  const stream = webSocketStream(socket as unknown as WebSocket)
  const reader = stream.readable.getReader()
  // 断言失败时流可能还开着：它让出任务用的 MessageChannel 会让测试进程一直不退
  t.after(() => reader.cancel().catch(() => {}))
  return { socket, reader, writer: stream.writable.getWriter() }
}

test('opening resolves once the runtime selects the ACP subprotocol', async (t) => {
  const sockets = installFakeWebSocket(t)
  const opening = openWebSocket(target, new AbortController().signal)
  const socket = sockets[0]
  assert.equal(socket.url, target.url)
  assert.deepEqual(socket.protocols, target.protocols)
  socket.open()
  assert.equal(await opening, socket)
  assert.equal(socket.onopen, null)
  assert.equal(socket.onclose, null)
  assert.deepEqual(socket.closes, [])
})

test('terminal handshake selects its own business subprotocol and rejects ACP', async t => {
  const sockets = installFakeWebSocket(t)
  const target = runtimeTerminalTarget({ httpBase: 'http://127.0.0.1:52011', token: 'secret' })
  const opening = openWebSocket(target, new AbortController().signal)
  sockets[0].open(TERMINAL_SUBPROTOCOL)
  assert.equal(await opening, sockets[0])
  const wrong = openWebSocket(target, new AbortController().signal)
  sockets[1].open(RUNTIME_ACP_SUBPROTOCOL)
  await assert.rejects(wrong, /protocol mismatch/)
})

test('a failed, foreign, slow or cancelled handshake rejects and closes the socket', async (t) => {
  const sockets = installFakeWebSocket(t)
  const failing = openWebSocket(target, new AbortController().signal)
  sockets[0].fail()
  await assert.rejects(failing, /acp websocket failed/)

  const foreign = openWebSocket(target, new AbortController().signal)
  sockets[1].open('')
  await assert.rejects(foreign, /acp websocket protocol mismatch/)
  assert.deepEqual(sockets[1].closes, [undefined])

  await assert.rejects(openWebSocket(target, new AbortController().signal, 5), /acp websocket timeout/)
  assert.deepEqual(sockets[2].closes, [undefined])

  const abort = new AbortController()
  const cancelled = openWebSocket(target, abort.signal)
  abort.abort(new Error('ACP connection cancelled'))
  await assert.rejects(cancelled, /ACP connection cancelled/)
  assert.deepEqual(sockets[3].closes, [undefined])
  // 迟到的事件不再起作用
  sockets[3].open()

  const aborted = new AbortController()
  aborted.abort(new Error('already cancelled'))
  await assert.rejects(openWebSocket(target, aborted.signal), /already cancelled/)
})

test('messages received before the runtime closes the socket are all delivered in order', async (t) => {
  const { socket, reader } = await opened(t, installFakeWebSocket(t))
  const messages = Array.from({ length: 40 }, (_, index) => ({ jsonrpc: '2.0', method: 'session/update', params: { index } }))
  for (const message of messages) socket.receive(JSON.stringify(message))
  socket.remoteClose()
  for (const expected of messages) assert.deepEqual((await reader.read()).value, expected)
  assert.deepEqual(await reader.read(), { value: undefined, done: true })
})

test('a frame that is not a JSON-RPC object breaks the channel', async (t) => {
  const sockets = installFakeWebSocket(t)
  for (const frame of ['{"jsonrpc":', '42', 'null', new ArrayBuffer(4)]) {
    const { socket, reader, writer } = await opened(t, sockets)
    const failed = assert.rejects(reader.read(), /acp websocket message error/)
    socket.receive(frame)
    await failed
    assert.deepEqual(socket.closes, [1000])
    assert.equal(socket.onmessage, null)
    await assert.rejects(writer.write({ jsonrpc: '2.0', method: 'late' }), /acp websocket closed/)
  }
})

test('writes go out as JSON text and closing either end closes the socket', async (t) => {
  const sockets = installFakeWebSocket(t)
  const byWriter = await opened(t, sockets)
  await byWriter.writer.write({ jsonrpc: '2.0', id: 1, method: 'initialize' })
  assert.deepEqual(byWriter.socket.sent, [{ jsonrpc: '2.0', id: 1, method: 'initialize' }])
  const pending = byWriter.reader.read()
  await byWriter.writer.close()
  assert.deepEqual(await pending, { value: undefined, done: true })
  assert.deepEqual(byWriter.socket.closes, [1000])

  const byReader = await opened(t, sockets)
  await byReader.reader.cancel()
  assert.deepEqual(byReader.socket.closes, [1000])

  const remote = await opened(t, sockets)
  remote.socket.remoteClose()
  assert.deepEqual(await remote.reader.read(), { value: undefined, done: true })
  await assert.rejects(remote.writer.write({ jsonrpc: '2.0', method: 'late' }), /acp websocket closed/)
})

test('a write while draining after the runtime closed is dropped instead of cutting the drain short', { timeout: 10_000 }, async (t) => {
  const { socket, reader, writer } = await opened(t, installFakeWebSocket(t))
  const messages = Array.from({ length: 40 }, (_, index) => ({ jsonrpc: '2.0', id: index, method: 'session/request_permission', params: { index } }))
  for (const message of messages) socket.receive(JSON.stringify(message))
  socket.remoteClose()
  for (const [index, expected] of messages.entries()) {
    assert.deepEqual((await reader.read()).value, expected)
    // SDK 收到请求就回复；对端已经关了，回复写不出去，但剩下的消息照样读完
    if (index < messages.length - 1) await writer.write({ jsonrpc: '2.0', id: expected.id, result: {} })
  }
  assert.deepEqual(await reader.read(), { value: undefined, done: true })
  assert.deepEqual(socket.sent, [])
  await assert.rejects(writer.write({ jsonrpc: '2.0', id: 39, result: {} }), /acp websocket closed/)
})

test('the /acp target keeps a path prefix in front of the runtime and names the protocol first', () => {
  assert.deepEqual(runtimeAcpTarget({ httpBase: 'http://127.0.0.1:52011', token: 'secret' }), { url: 'ws://127.0.0.1:52011/acp', protocols: ['monkeyai.v1', 'monkeyai.token.secret'] })
  assert.equal(runtimeAcpTarget({ httpBase: 'https://relay.example/runtimes/r1', token: 't' }).url, 'wss://relay.example/runtimes/r1/acp')
  assert.equal(runtimeAcpTarget({ httpBase: 'https://relay.example/runtimes/r1/', token: 't' }).url, 'wss://relay.example/runtimes/r1/acp')
})
