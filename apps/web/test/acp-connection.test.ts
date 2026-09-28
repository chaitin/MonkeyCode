import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as acp from '@agentclientprotocol/sdk'
import { portStream } from '../src/services/acp/port-stream.ts'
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
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', 'window', code)(
    (id: string) => {
      if (id === '@agentclientprotocol/sdk') return acp
      if (id === '@monkeyai/host-bridge') return { ACP_PORT_MESSAGE: PORT, ACP_CLOSED_MESSAGE: CLOSED }
      if (id === './port-stream') return { portStream }
      if (id === '@/services/host')
        return {
          host: {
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
  }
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

test('runtime exit during port handoff rejects pending initialization and reports disconnection', async (t) => {
  const f = fixture()
  t.after(() => f.service.disconnect())
  let disconnected = 0
  f.service.setHandlers({
    onUpdate() {},
    onSessionState() {},
    onRequestCancelled() {},
    onConfigChanged() {},
    onPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
    onQuestion: async () => ({ cancelled: true }),
    onDisconnect: () => {
      disconnected++
    },
  })
  const connecting = f.service.connect()
  const cancelled = assert.rejects(connecting, /cancelled/)
  await tick()
  f.dispatch({ type: CLOSED })
  await cancelled
  assert.equal(disconnected, 1)
  assert.equal(f.open(f.requests[0]).port.closed, true)
  assert.equal(f.listeners.size, 1)
})
