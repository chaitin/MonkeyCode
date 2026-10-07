import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as acp from '@agentclientprotocol/sdk'
import { portStream } from '../src/services/acp/port-stream.ts'
import * as websocketStream from '../src/services/acp/websocket-stream.ts'
import * as errors from '../src/shared/errors.ts'
import { createSourceLoader } from './helpers/load-source.ts'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现
import * as protocol from '@monkeyai/protocol'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const compile = (file: string) =>
  ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const tick = () => new Promise((resolve) => setImmediate(resolve))
const settle = async () => { for (let i = 0; i < 6; i++) await tick() }
const PORT = 'monkeyai:acp-port'
const CLOSED = 'monkeyai:acp-closed'

// 只截获超时用的长定时器，其余照常走真实 setTimeout，避免影响 SDK 和 React 的内部调度
function fakeTimers(t: any, match: (delay: number) => boolean) {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }
  const pending = new Map<number, { callback: () => void; delay: number }>()
  let id = 10_000
  globalThis.setTimeout = ((callback: () => void, delay?: number, ...args: unknown[]) => {
    if (typeof delay === 'number' && match(delay)) {
      pending.set(++id, { callback, delay })
      return id
    }
    return real.setTimeout(callback, delay, ...args)
  }) as typeof setTimeout
  globalThis.clearTimeout = ((key: unknown) => {
    if (typeof key === 'number' && pending.delete(key)) return
    real.clearTimeout(key as any)
  }) as typeof clearTimeout
  t.after(() => Object.assign(globalThis, real))
  return {
    pending,
    delays: () => [...pending.values()].map((entry) => entry.delay),
    fire: () => {
      const entries = [...pending.entries()]
      pending.clear()
      entries.forEach(([, entry]) => entry.callback())
    },
  }
}

function service() {
  const listeners = new Set<(event: any) => void>()
  const window = {
    addEventListener: (_: string, listener: (event: any) => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: (event: any) => void) => listeners.delete(listener),
  }
  const dispatch = (data: unknown, ports: unknown[] = []) => { for (const listener of [...listeners]) listener({ source: window, data, ports }) }
  const requests: string[] = []
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', 'window', compile('../src/services/acp/index.ts'))(
    (id: string) => {
      if (id === '@agentclientprotocol/sdk') return acp
      if (id === '@monkeyai/host-bridge') return { ACP_PORT_MESSAGE: PORT, ACP_CLOSED_MESSAGE: CLOSED }
      if (id === './port-stream') return { portStream }
      if (id === './websocket-stream') return websocketStream
      if (id === '@/services/host') return { host: { getRuntimeEndpoint: async () => null, connectAcp: async (id: string) => { requests.push(id) } } }
      if (id === '@monkeyai/protocol') return protocol
      if (id === '@monkeyai/protocol/methods') return require(id)
      throw new Error(`Unexpected import: ${id}`)
    },
    module.exports, module, window,
  )
  const api = module.exports as typeof import('../src/services/acp/index.ts')
  /** 打开通道并完成 initialize，返回能手工回复请求的端口 */
  const open = async () => {
    const connecting = api.connect()
    await tick()
    const sent: any[] = []
    const port = { closed: false, onmessage: null as ((event: any) => void) | null, onmessageerror: null, start() {}, close() { this.closed = true }, postMessage(message: any) { sent.push(message) } }
    dispatch({ type: PORT, requestId: requests.at(-1) }, [port])
    await settle()
    const init = sent.find((message) => message.method === 'initialize')
    assert.ok(init, 'initialize must be sent')
    port.onmessage?.({ data: { jsonrpc: '2.0', id: init.id, result: { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: {} } } })
    const agent = await connecting
    return { agent, sent, reply: (method: string, result: unknown) => {
      const request = sent.find((message) => message.method === method)
      assert.ok(request, `request ${method} must be sent`)
      port.onmessage?.({ data: { jsonrpc: '2.0', id: request.id, result } })
    } }
  }
  return { api, open }
}

test('request timeouts follow the method policy', () => {
  const { api } = service()
  assert.equal(api.requestTimeout(acp.methods.agent.session.prompt), null)
  assert.equal(api.requestTimeout('_monkeyai/design/canvas/media'), null)
  assert.equal(api.requestTimeout(acp.methods.agent.session.new), api.LONG_REQUEST_TIMEOUT_MS)
  assert.equal(api.requestTimeout('_monkeyai/resources/skills/import'), api.LONG_REQUEST_TIMEOUT_MS)
  assert.equal(api.requestTimeout('_monkeyai/session/resources/set'), api.LONG_REQUEST_TIMEOUT_MS)
  assert.equal(api.requestTimeout('_monkeyai/session/messages'), api.REQUEST_TIMEOUT_MS)
  assert.equal(api.requestTimeout(acp.methods.agent.session.list), api.REQUEST_TIMEOUT_MS)
})

test('a request the runtime never answers rejects with acp_timeout without dropping the connection', async (t) => {
  const { api, open } = service()
  t.after(() => api.disconnect())
  const timers = fakeTimers(t, (delay) => delay === api.REQUEST_TIMEOUT_MS || delay === api.LONG_REQUEST_TIMEOUT_MS)
  let disconnected = 0
  api.setHandlers({ onUpdate() {}, onSessionState() {}, onRequestCancelled() {}, onConfigChanged() {}, onPermission: async () => ({ outcome: { outcome: 'cancelled' } }), onQuestion: async () => ({ cancelled: true }), onDisconnect: () => { disconnected++ } })
  const { agent, sent, reply } = await open()
  assert.equal(await api.connect(), agent, 'the wrapped agent is reused for the same connection')

  const stuck = agent.request('_monkeyai/session/messages', { sessionId: 's' })
  const prompt = agent.request(acp.methods.agent.session.prompt, { sessionId: 's', prompt: [] })
  await tick()
  assert.deepEqual(timers.delays(), [api.REQUEST_TIMEOUT_MS], 'session/prompt never arms a timeout')
  timers.fire()
  await assert.rejects(stuck, (error: any) => error.message === 'acp_timeout' && error.name === 'AcpTimeoutError' && error.method === '_monkeyai/session/messages')
  assert.equal(disconnected, 0)
  assert.equal(await api.connect(), agent, 'a timeout keeps the connection')

  // 迟到的回复只是被忽略，不会再抛错；正常回复的请求会清掉自己的定时器
  reply('_monkeyai/session/messages', { messages: [] })
  const quick = agent.request(acp.methods.agent.session.list, {})
  await tick()
  assert.equal(timers.pending.size, 1)
  reply(acp.methods.agent.session.list, { sessions: [] })
  assert.deepEqual(await quick, { sessions: [] })
  assert.equal(timers.pending.size, 0)
  reply(acp.methods.agent.session.prompt, { stopReason: 'end_turn' })
  assert.deepEqual(await prompt, { stopReason: 'end_turn' })
  assert.equal(sent.filter((message) => message.method).length, 4)
})

test('history and configuration loading reset their busy flags when a request times out', async () => {
  const { create } = require('zustand')
  const { methods } = require('@agentclientprotocol/sdk')
  const agent = { request: async (method: string) => { throw Object.assign(new Error('acp_timeout'), { name: 'AcpTimeoutError', method }) } }
  const loader = createSourceLoader({ '@/services/host': { host: {} }, zustand: { create }, '@/services/acp': { connect: async () => agent, disconnect: () => {}, methods, setHandlers: () => {} }, '@/shared/errors': errors })
  const store = loader.load(loader.source('features/sessions/store.ts')).useSessions
  store.setState({ sessions: [{ id: 's', cwd: '/w', title: '', status: 'idle', updatedAt: '' }] })
  await store.getState().open('s')
  assert.equal(store.getState().views.s.loading, null)
  assert.equal(store.getState().views.s.historyError, 'acp_timeout')
  await assert.rejects(store.getState().setMode('s', 'plan'), /acp_timeout/)
  assert.equal(store.getState().views.s.configuring, false)
  assert.equal(store.getState().views.s.mode, 'auto', 'a failed mode change leaves the mode untouched')
  store.getState().reset()
})
