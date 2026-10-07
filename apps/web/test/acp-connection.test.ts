import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as acp from '@agentclientprotocol/sdk'
import * as websocketStream from '../src/services/acp/websocket-stream.ts'
import { installFakeWebSocket, type FakeWebSocket } from './helpers/fake-websocket.ts'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现；扩展方法表同理
import * as protocol from '@monkeyai/protocol'
import * as protocolMethods from '@monkeyai/protocol/methods'

// 页面只经 WebSocket 连运行时：地址由宿主给，连不上就再问一次，地址没变就算失败；断开、换账号时旧连接作废。

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/services/acp/index.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const tick = () => new Promise((resolve) => setImmediate(resolve))
const settle = async () => { for (let i = 0; i < 6; i++) await tick() }
const RUNTIME = { httpBase: 'http://127.0.0.1:52011', token: 'secret' }

function fixture(t: TestContext) {
  const sockets = installFakeWebSocket(t)
  let endpoint = async (): Promise<protocol.RuntimeEndpoint | null> => RUNTIME
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', code)(
    (id: string) => {
      if (id === '@agentclientprotocol/sdk') return acp
      if (id === './websocket-stream') return websocketStream
      if (id === '@/services/host') return { host: { getRuntimeEndpoint: () => endpoint() } }
      if (id === '@monkeyai/protocol') return protocol
      if (id === '@monkeyai/protocol/methods') return protocolMethods
      throw new Error(`Unexpected import: ${id}`)
    },
    module.exports,
    module,
  )
  const service = module.exports as typeof import('../src/services/acp/index.ts')
  t.after(() => service.disconnect())
  return {
    service,
    sockets,
    setEndpoint: (fn: typeof endpoint) => { endpoint = fn },
  }
}

/** 让 socket 打开并应答 initialize */
async function accept(socket: FakeWebSocket) {
  socket.open()
  await settle()
  const initialize = socket.sent.find((message) => message.method === 'initialize')
  assert.ok(initialize)
  socket.receive(JSON.stringify({ jsonrpc: '2.0', id: initialize.id, result: { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: {} } }))
  return initialize
}

function counting(f: ReturnType<typeof fixture>) {
  const state = { disconnected: 0 }
  f.service.setHandlers({ onUpdate() {}, onSessionState() {}, onRequestCancelled() {}, onConfigChanged() {}, onPermission: async () => ({ outcome: { outcome: 'cancelled' } }), onQuestion: async () => ({ cancelled: true }), onDisconnect: () => { state.disconnected++ } })
  return state
}

test('the client reaches the runtime over WebSocket, negotiates message snapshots, and reports a remote close once', { timeout: 10_000 }, async (t) => {
  const f = fixture(t)
  const state = counting(f)
  const connecting = f.service.connect()
  assert.equal(f.service.connect(), connecting)
  await settle()
  const socket = f.sockets[0]
  assert.equal(socket.url, 'ws://127.0.0.1:52011/acp')
  assert.deepEqual(socket.protocols, ['monkeyai.v1', 'monkeyai.token.secret'])
  const initialize = await accept(socket)
  assert.equal(initialize.params.clientCapabilities._meta.messageSnapshots, true)
  const agent = await connecting
  assert.equal(await f.service.connect(), agent)
  socket.remoteClose()
  await settle()
  assert.equal(state.disconnected, 1)
  assert.notEqual(f.service.connect(), connecting)
})

test('notifications from a disconnected channel are ignored', { timeout: 10_000 }, async (t) => {
  const f = fixture(t)
  const received: protocol.SessionMessageNotification[] = []
  f.service.setHandlers({ onUpdate() {}, onMessage(message) { received.push(message) }, onSessionState() {}, onDisconnect() {}, onConfigChanged() {}, onRequestCancelled() {}, onPermission: async () => ({ outcome: { outcome: 'cancelled' } }), onQuestion: async () => ({ cancelled: true }) })
  const connecting = f.service.connect()
  await settle()
  await accept(f.sockets[0])
  await connecting
  const params: protocol.SessionMessageNotification = { sessionId: 's', message: { id: 'u1', queueMessageId: 'q1', role: 'user', at: 1, parts: [{ type: 'text', text: 'hello' }] }, eventSeq: 10 }
  const notification = JSON.stringify({ jsonrpc: '2.0', method: '_monkeyai/session/message', params })
  f.sockets[0].receive(notification)
  await settle()
  assert.deepEqual(received, [params])
  f.service.disconnect()
  f.sockets[0].receive(notification)
  await settle()
  assert.equal(received.length, 1)
})

test('host errors while resolving the endpoint fail the connection and a later attempt can succeed', { timeout: 10_000 }, async (t) => {
  const f = fixture(t)
  f.setEndpoint(async () => { throw new Error('runtime_failed') })
  await assert.rejects(f.service.connect(), /runtime_failed/)
  assert.equal(f.sockets.length, 0)
  f.setEndpoint(async () => RUNTIME)
  const connecting = f.service.connect()
  await settle()
  await accept(f.sockets[0])
  await connecting
})

test('without a host endpoint, or with one that keeps refusing, the connection fails as runtime_unavailable', { timeout: 10_000 }, async (t) => {
  const f = fixture(t)
  const warn = t.mock.method(console, 'warn', () => {})
  f.setEndpoint(async () => null)
  await assert.rejects(f.service.connect(), /runtime_unavailable/)
  f.setEndpoint(async () => RUNTIME)
  const connecting = f.service.connect()
  const failed = assert.rejects(connecting, /runtime_unavailable/)
  await settle()
  f.sockets[0].fail()
  await failed
  assert.equal(f.sockets.length, 1, 'the same address is not retried')
  assert.equal(warn.mock.callCount(), 1)
})

test('after a failed WebSocket the client asks the host again and reaches the restarted runtime', { timeout: 10_000 }, async (t) => {
  const f = fixture(t)
  t.mock.method(console, 'warn', () => {})
  const restarted = { httpBase: 'http://127.0.0.1:52012', token: 'fresh' }
  let asked = 0
  f.setEndpoint(async () => (asked++ ? restarted : RUNTIME))
  const connecting = f.service.connect()
  await settle()
  f.sockets[0].fail()
  await settle()
  assert.equal(f.sockets[1].url, 'ws://127.0.0.1:52012/acp')
  await accept(f.sockets[1])
  await connecting
  assert.equal(asked, 2)
})

test('switching accounts while the WebSocket is opening closes it', { timeout: 10_000 }, async (t) => {
  const f = fixture(t)
  const old = f.service.connect()
  const cancelled = assert.rejects(old, /cancelled/)
  await settle()
  f.service.disconnect()
  await cancelled
  assert.deepEqual(f.sockets[0].closes, [undefined])
})

test('switching accounts during initialization cancels the old connection and preserves the new one', { timeout: 10_000 }, async (t) => {
  const f = fixture(t)
  const old = f.service.connect()
  const cancelled = assert.rejects(old)
  await settle()
  const stale = f.sockets[0]
  stale.open()
  await settle()
  f.service.disconnect()
  const current = f.service.connect()
  await cancelled
  assert.ok(stale.closes.length > 0, 'the old socket is closed')
  assert.equal(f.service.connect(), current, 'old cleanup must not clear the new pending connection')
  await settle()
  await accept(f.sockets[1])
  const agent = await current
  assert.equal(await f.service.connect(), agent)
})
