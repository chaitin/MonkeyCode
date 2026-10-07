import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { webSocketStream } from './websocket.ts'

class FakeSocket extends EventEmitter {
  readyState = 1
  sent: unknown[] = []
  closes = 0
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  close() {
    this.closes++
    this.readyState = 3
  }
}

function fixture() {
  const socket = new FakeSocket()
  const stream = webSocketStream(socket)
  return { socket, reader: stream.readable.getReader(), writer: stream.writable.getWriter() }
}

test('text frames become messages in order and binary frames are ignored', async () => {
  const { socket, reader } = fixture()
  socket.emit('message', Buffer.from('{"jsonrpc":"2.0","method":"a"}'), false)
  socket.emit('message', Buffer.from('{"jsonrpc":"2.0","method":"ignored"}'), true)
  socket.emit('message', '{"jsonrpc":"2.0","method":"中文"}', false)
  assert.deepEqual((await reader.read()).value, { jsonrpc: '2.0', method: 'a' })
  assert.deepEqual((await reader.read()).value, { jsonrpc: '2.0', method: '中文' })
  assert.deepEqual(socket.sent, [])
})

test('malformed frames are answered with JSON-RPC errors and do not end the stream', async () => {
  const { socket, reader } = fixture()
  for (const frame of ['{"jsonrpc":', '42', '"text"', 'null']) socket.emit('message', Buffer.from(frame), false)
  socket.emit('message', Buffer.from('{"jsonrpc":"2.0","id":1,"method":"initialize"}'), false)
  assert.deepEqual((await reader.read()).value, { jsonrpc: '2.0', id: 1, method: 'initialize' })
  assert.deepEqual(socket.sent, [
    { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
    { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
    { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
    { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
  ])
})

test('writes are sent as JSON text and fail once the socket is gone', async () => {
  const { socket, writer } = fixture()
  await writer.write({ jsonrpc: '2.0', id: 1, result: {} })
  assert.deepEqual(socket.sent, [{ jsonrpc: '2.0', id: 1, result: {} }])
  socket.readyState = 2
  await assert.rejects(writer.write({ jsonrpc: '2.0', method: 'late' }), /acp websocket closed/)
})

test('a socket close ends reading and a socket error fails it', async () => {
  const closed = fixture()
  const pending = closed.reader.read()
  closed.socket.emit('close')
  assert.deepEqual(await pending, { value: undefined, done: true })

  const failed = fixture()
  const failing = assert.rejects(failed.reader.read(), /reset/)
  failed.socket.emit('error', new Error('reset'))
  await failing
  failed.socket.emit('message', Buffer.from('{"jsonrpc":"2.0","method":"late"}'), false)
})

test('either end of the stream finishing closes the socket', async () => {
  const byWriter = fixture()
  const pending = byWriter.reader.read()
  await byWriter.writer.close()
  assert.equal(byWriter.socket.closes, 1)
  assert.deepEqual(await pending, { value: undefined, done: true })

  const byReader = fixture()
  await byReader.reader.cancel()
  assert.equal(byReader.socket.closes, 1)
  byReader.socket.emit('message', Buffer.from('{"jsonrpc":"2.0","method":"late"}'), false)
  await assert.rejects(byReader.writer.write({ jsonrpc: '2.0', method: 'late' }), /acp websocket closed/)
})
