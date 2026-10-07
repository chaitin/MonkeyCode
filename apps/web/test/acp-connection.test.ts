import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as acp from '@agentclientprotocol/sdk'
import { portStream } from '../src/services/acp/port-stream.ts'
import * as websocketStream from '../src/services/acp/websocket-stream.ts'
import { installFakeWebSocket } from './helpers/fake-websocket.ts'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现；扩展方法表同理
import * as protocol from '@monkeyai/protocol'
import * as protocolMethods from '@monkeyai/protocol/methods'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/services/acp/index.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const tick = () => new Promise((resolve) => setImmediate(resolve))
const PORT = 'monkeyai:acp-port'
const CLOSED = 'monkeyai:acp-closed'

function fixture() {
  const listeners = new Set<(event: any) => void>()
  const window = {
    addEventListener: (_: string, listener: (event: any) => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: (event: any) => void) => listeners.delete(listener),
  }
  const dispatch = (data: unknown, ports: unknown[] = []) => {
    for (const listener of [...listeners]) listener({ source: window, data, ports })
  }
  const requests: string[] = []
  let handoff = async (_: string) => {}
  let endpoint = async (): Promise<protocol.RuntimeEndpoint | null> => null
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', 'window', code)(
    (id: string) => {
      if (id === '@agentclientprotocol/sdk') return acp
      if (id === '@monkeyai/host-bridge') return { ACP_PORT_MESSAGE: PORT, ACP_CLOSED_MESSAGE: CLOSED }
      if (id === './port-stream') return { portStream }
      if (id === './websocket-stream') return websocketStream
      if (id === '@/services/host')
        return {
          host: {
            getRuntimeEndpoint: () => endpoint(),
            connectAcp: (id: string) => {
              requests.push(id)
              return handoff(id)
            },
          },
        }
      if (id === '@monkeyai/protocol') return protocol
      if (id === '@monkeyai/protocol/methods') return protocolMethods
      throw new Error(`Unexpected import: ${id}`)
    },
    module.exports,
    module,
    window,
  )
  const service = module.exports as typeof import('../src/services/acp/index.ts')
  const open = (requestId: string) => {
    const messages: any[] = []
    let initialized!: () => void
    const initializing = new Promise<void>((resolve) => {
      initialized = resolve
    })
    const port = {
      closed: false,
      onmessage: null as ((event: any) => void) | null,
      onmessageerror: null,
      start() {},
      close() {
        this.closed = true
      },
      postMessage(message: any) {
        messages.push(message)
        if (message.method === 'initialize') initialized()
      },
    }
    dispatch({ type: PORT, requestId }, [port])
    return {
      port,
      messages,
      initializing,
      initialized: () => {
        const request = messages.find((message) => message.method === 'initialize')
        assert.ok(request)
        port.onmessage?.({ data: { jsonrpc: '2.0', id: request.id, result: { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: {} } } })
      },
    }
  }
  return {
    service,
    requests,
    listeners,
    open,
    dispatch,
    setHandoff: (fn: typeof handoff) => {
      handoff = fn
    },
    setEndpoint: (fn: typeof endpoint) => {
      endpoint = fn
    },
  }
}

const settle = async () => { for (let i = 0; i < 6; i++) await tick() }
const RUNTIME = { httpBase: 'http://127.0.0.1:52011', token: 'secret' }

function counting(f: ReturnType<typeof fixture>) {
  const state = { disconnected: 0 }
  f.service.setHandlers({ onUpdate() {}, onSessionState() {}, onRequestCancelled() {}, onConfigChanged() {}, onPermission: async () => ({ outcome: { outcome: 'cancelled' } }), onQuestion: async () => ({ cancelled: true }), onDisconnect: () => { state.disconnected++ } })
  return state
}

test('host connection failures release the port waiter and allow another connection', async (t) => {
  const f = fixture()
  t.after(() => f.service.disconnect())
  f.setHandoff(async () => {
    throw new Error('runtime failed')
  })
  await assert.rejects(f.service.connect(), /runtime failed/)
  assert.equal(f.listeners.size, 1, 'only the lifetime close listener should remain')
  f.setHandoff(async () => {})
  const connecting = f.service.connect()
  assert.equal(f.service.connect(), connecting)
  await tick()
  const channel = f.open(f.requests.at(-1)!)
  await channel.initializing
  channel.initialized()
  const agent = await connecting
  assert.equal(await f.service.connect(), agent)
})

test('the client negotiates complete message snapshots and ignores notifications from a disconnected channel', async t => {
  const f = fixture()
  t.after(() => f.service.disconnect())
  const received: protocol.SessionMessageNotification[] = []
  f.service.setHandlers({ onUpdate() {}, onMessage(message) { received.push(message) }, onSessionState() {}, onDisconnect() {}, onConfigChanged() {}, onRequestCancelled() {}, onPermission: async () => ({ outcome: { outcome: 'cancelled' } }), onQuestion: async () => ({ cancelled: true }) })
  const connecting = f.service.connect()
  await tick()
  const channel = f.open(f.requests[0])
  await channel.initializing
  assert.equal(channel.messages.find(message => message.method === 'initialize').params.clientCapabilities._meta.messageSnapshots, true)
  channel.initialized()
  await connecting
  const params: protocol.SessionMessageNotification = { sessionId: 's', message: { id: 'u1', queueMessageId: 'q1', role: 'user', at: 1, parts: [{ type: 'text', text: 'hello' }] }, eventSeq: 10 }
  const notification = { data: { jsonrpc: '2.0', method: '_monkeyai/session/message', params } }
  channel.port.onmessage?.(notification)
  await tick()
  assert.deepEqual(received, [params])
  f.service.disconnect()
  channel.port.onmessage?.(notification)
  await tick()
  assert.equal(received.length, 1)
})

test('switching accounts while waiting for a port closes late replies without initializing them', async (t) => {
  const f = fixture()
  t.after(() => f.service.disconnect())
  const old = f.service.connect()
  const cancelled = assert.rejects(old, /cancelled/)
  await tick()
  const oldId = f.requests[0]
  f.service.disconnect()
  const current = f.service.connect()
  await cancelled
  await tick()
  assert.equal(f.service.connect(), current, 'old cleanup must not clear the new pending connection')
  const stale = f.open(oldId)
  assert.equal(stale.port.closed, true)
  assert.equal(stale.messages.length, 0)
  const channel = f.open(f.requests[1])
  await channel.initializing
  channel.initialized()
  await current
  const duplicate = f.open(f.requests[1])
  assert.equal(duplicate.port.closed, true)
})

test('switching accounts during initialization cancels the old connection and preserves the new one', async (t) => {
  const f = fixture()
  t.after(() => f.service.disconnect())
  const old = f.service.connect()
  const cancelled = assert.rejects(old)
  await tick()
  const stale = f.open(f.requests[0])
  await stale.initializing
  f.service.disconnect()
  const current = f.service.connect()
  await cancelled
  await tick()
  assert.equal(stale.port.closed, true)
  assert.equal(f.service.connect(), current)
  stale.initialized()
  const channel = f.open(f.requests[1])
  await channel.initializing
  channel.initialized()
  const agent = await current
  assert.equal(await f.service.connect(), agent)
})

test('runtime exit after the port handoff rejects pending initialization and reports disconnection', { timeout: 10_000 }, async (t) => {
  const f = fixture()
  t.after(() => f.service.disconnect())
  const state = counting(f)
  const connecting = f.service.connect()
  const cancelled = assert.rejects(connecting, /ACP connection (cancelled|closed)/)
  await tick()
  // 宿主先交出端口、随后报运行时退出：初始化永远等不到回复，只能靠这条通知结束
  const channel = f.open(f.requests[0])
  await channel.initializing
  f.dispatch({ type: CLOSED })
  await cancelled
  assert.equal(state.disconnected, 1)
  assert.equal(channel.port.closed, true)
  assert.equal(f.listeners.size, 1)
})

test('an exit notice from the previous runtime does not cancel a connection still waiting for its port', { timeout: 10_000 }, async (t) => {
  const f = fixture()
  t.after(() => f.service.disconnect())
  const state = counting(f)
  const connecting = f.service.connect()
  await tick()
  // 宿主的通知有序：旧运行时的退出通知先到，新运行时的端口后到
  f.dispatch({ type: CLOSED })
  const channel = f.open(f.requests[0])
  await channel.initializing
  channel.initialized()
  await connecting
  assert.equal(state.disconnected, 0)
})

test('with an endpoint from the host the client talks to the runtime over WebSocket and ignores the port-only exit notice', { timeout: 10_000 }, async (t) => {
  const sockets = installFakeWebSocket(t)
  const f = fixture()
  t.after(() => f.service.disconnect())
  const state = counting(f)
  f.setEndpoint(async () => RUNTIME)
  const connecting = f.service.connect()
  await settle()
  const socket = sockets[0]
  assert.equal(socket.url, 'ws://127.0.0.1:52011/acp')
  assert.deepEqual(socket.protocols, ['monkeyai.v1', 'monkeyai.token.secret'])
  socket.open()
  await settle()
  const initialize = socket.sent.find((message) => message.method === 'initialize')
  assert.ok(initialize)
  socket.receive(JSON.stringify({ jsonrpc: '2.0', id: initialize.id, result: { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: {} } }))
  const agent = await connecting
  assert.deepEqual(f.requests, [], 'no MessagePort is requested')
  // 宿主的退出通知只对 MessagePort 通道有意义；WebSocket 自己会报告断开
  f.dispatch({ type: CLOSED })
  assert.equal(await f.service.connect(), agent)
  assert.equal(state.disconnected, 0)
  socket.remoteClose()
  await settle()
  assert.equal(state.disconnected, 1)
  assert.notEqual(f.service.connect(), connecting)
})

test('a WebSocket that will not open falls back to the host MessagePort, which still honours the exit notice', { timeout: 10_000 }, async (t) => {
  const sockets = installFakeWebSocket(t)
  const warn = t.mock.method(console, 'warn', () => {})
  const f = fixture()
  t.after(() => f.service.disconnect())
  const state = counting(f)
  f.setEndpoint(async () => RUNTIME)
  const connecting = f.service.connect()
  await settle()
  sockets[0].fail()
  await settle()
  assert.equal(warn.mock.callCount(), 1)
  assert.equal(f.requests.length, 1)
  const channel = f.open(f.requests[0])
  await channel.initializing
  channel.initialized()
  await connecting
  f.dispatch({ type: CLOSED })
  assert.equal(state.disconnected, 1)
  assert.equal(channel.port.closed, true)
})

test('host errors while resolving the endpoint fail the connection without asking for a port', { timeout: 10_000 }, async (t) => {
  const f = fixture()
  t.after(() => f.service.disconnect())
  f.setEndpoint(async () => { throw new Error('runtime_failed') })
  await assert.rejects(f.service.connect(), /runtime_failed/)
  assert.deepEqual(f.requests, [])
})

test('switching accounts while the WebSocket is opening closes it without falling back', { timeout: 10_000 }, async (t) => {
  const sockets = installFakeWebSocket(t)
  const f = fixture()
  t.after(() => f.service.disconnect())
  f.setEndpoint(async () => RUNTIME)
  const old = f.service.connect()
  const cancelled = assert.rejects(old, /cancelled/)
  await settle()
  f.service.disconnect()
  await cancelled
  assert.deepEqual(sockets[0].closes, [undefined])
  await settle()
  assert.deepEqual(f.requests, [], 'a cancelled attempt does not fall back to a port')
})

test('after a failed WebSocket the client asks the host again and reaches the restarted runtime directly', { timeout: 10_000 }, async (t) => {
  const sockets = installFakeWebSocket(t)
  t.mock.method(console, 'warn', () => {})
  const f = fixture()
  t.after(() => f.service.disconnect())
  const restarted = { httpBase: 'http://127.0.0.1:52012', token: 'fresh' }
  let asked = 0
  f.setEndpoint(async () => (asked++ ? restarted : RUNTIME))
  const connecting = f.service.connect()
  await settle()
  sockets[0].fail()
  await settle()
  assert.equal(sockets[1].url, 'ws://127.0.0.1:52012/acp')
  sockets[1].open()
  await settle()
  const initialize = sockets[1].sent.find((message) => message.method === 'initialize')
  sockets[1].receive(JSON.stringify({ jsonrpc: '2.0', id: initialize.id, result: { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: {} } }))
  await connecting
  assert.equal(asked, 2)
  assert.deepEqual(f.requests, [], 'no MessagePort fallback')
})
