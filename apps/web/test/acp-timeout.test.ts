/**
 * [INPUT]: 依赖 ACP 连接封装、可控 WebSocket 和宿主端点。
 * [OUTPUT]: 验证请求期限、超时诊断及日志故障隔离、取消与断线错误，隔离各类能力的连接生命周期；仅当前导入的进度延长其等待期限。
 * [POS]: ACP 等待行为回归；目录与文件能力不改变普通请求期限。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as acp from '@agentclientprotocol/sdk'
import type { AcpTimeoutDiagnostic, HostApi } from '@monkeyai/host-bridge'
import * as websocketStream from '../src/services/acp/websocket-stream.ts'
import { installFakeWebSocket } from './helpers/fake-websocket.ts'
import * as errors from '../src/shared/errors.ts'
import { createSourceLoader } from './helpers/load-source.ts'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现
import * as protocol from '@monkeyai/protocol'
import { ClientResourceSupport } from '../src/services/acp/resource-support.ts'
import { TerminalClient } from '../src/services/terminal/client.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const compile = (file: string) =>
  ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const tick = () => new Promise((resolve) => setImmediate(resolve))
const settle = async () => { for (let i = 0; i < 6; i++) await tick() }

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

function service(reportAcpTimeout?: HostApi['reportAcpTimeout']) {
  const module = { exports: {} as any }
  const resourceSupport = new ClientResourceSupport()
  const terminals = new TerminalClient(async () => ({ httpBase: 'http://127.0.0.1:52011', token: 'secret' }))
  new Function('require', 'exports', 'module', compile('../src/services/acp/index.ts'))(
    (id: string) => {
      if (id === '@agentclientprotocol/sdk') return acp
      if (id === 'i18next') return require('i18next')
      if (id === './websocket-stream') return websocketStream
      if (id === './operations') return { attachOperations() {}, clientOperations: { detach() {} } }
      if (id === './uploads') return { clientUploads: { attach() {}, detach() {} } }
      if (id === './files') return { clientFiles: { attach() {}, detach() {} } }
      if (id === './file-references') return { clientFileReferences: { attach() {}, detach() {} } }
      if (id === './directories') return { clientDirectories: { attach() {}, detach() {} } }
      if (id === './session-reads') return { clientSessionReads: { attach() {}, detach() {} } }
      if (id === './config-reads') return { clientConfigReads: { attach() {}, detach() {} } }
      if (id === './interaction-reads') return { clientInteractionReads: { attach() {}, detach() {} } }
      if (id === './capability-writes') return { clientCapabilityWrites: { attach() {}, detach() {} } }
      if (id === './resource-writes') return { clientResourceWrites: { attach() {}, detach() {} } }
      if (id === './resource-support') return { clientResourceSupport: resourceSupport }
      if (id === '../terminal/index.ts') return { clientTerminals: terminals }
      if (id === '@/services/host') return { host: { reportAcpTimeout, getRuntimeEndpoint: async () => ({ httpBase: 'http://127.0.0.1:52011', token: 'secret' }) } }
      if (id === '@monkeyai/protocol') return protocol
      if (id === '@monkeyai/protocol/methods') return require(id)
      throw new Error(`Unexpected import: ${id}`)
    },
    module.exports, module,
  )
  const api = module.exports as typeof import('../src/services/acp/index.ts')
  /** 打开 WebSocket 并完成 initialize，返回能手工回复请求的 socket */
  const open = async (t: TestContext) => {
    const sockets = installFakeWebSocket(t)
    const connecting = api.connect()
    await settle()
    const socket = sockets[0]
    socket.open()
    await settle()
    const sent = socket.sent
    const init = sent.find((message) => message.method === 'initialize')
    assert.ok(init, 'initialize must be sent')
    socket.receive(JSON.stringify({ jsonrpc: '2.0', id: init.id, result: { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: {} } }))
    const agent = await connecting
    return { agent, sent, socket, reply: (method: string, result: unknown) => {
      const request = sent.find((message) => message.method === method)
      assert.ok(request, `request ${method} must be sent`)
      socket.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
    } }
  }
  return { api, open }
}

test('request timeouts follow the method policy', () => {
  const { api } = service()
  assert.equal(api.requestTimeout(acp.methods.agent.session.prompt), null)
  assert.equal(api.requestTimeout(acp.methods.agent.session.new), api.LONG_REQUEST_TIMEOUT_MS)
  assert.equal(api.requestTimeout('_monkeyai/resources/skills/import'), api.LONG_REQUEST_TIMEOUT_MS)
  assert.equal(api.requestTimeout('_monkeyai/resources/experts/import'), api.EXPERT_IMPORT_TIMEOUT_MS)
  assert.equal(api.requestTimeout('_monkeyai/session/resources/set'), api.LONG_REQUEST_TIMEOUT_MS)
  assert.equal(api.requestTimeout('_monkeyai/kb/imports/upload'), 16 * 60_000)
  assert.equal(api.requestTimeout('_monkeyai/kb/documents/original'), api.LONG_REQUEST_TIMEOUT_MS)
  assert.equal(api.requestTimeout('_monkeyai/kb/assets/get'), api.LONG_REQUEST_TIMEOUT_MS)
  assert.equal(api.requestTimeout('_monkeyai/kb/imports/query'), api.REQUEST_TIMEOUT_MS)
  assert.equal(api.requestTimeout('_monkeyai/session/messages'), api.REQUEST_TIMEOUT_MS)
  assert.equal(api.requestTimeout(acp.methods.agent.session.list), api.REQUEST_TIMEOUT_MS)
})

test('an unanswered request reports timeout metadata once without dropping the connection', async (t) => {
  const diagnostics: AcpTimeoutDiagnostic[] = []
  const { api, open } = service(async diagnostic => { diagnostics.push(diagnostic) })
  let now = 1000
  t.mock.method(performance, 'now', () => now)
  t.after(() => api.disconnect())
  const timers = fakeTimers(t, (delay) => delay === api.REQUEST_TIMEOUT_MS || delay === api.LONG_REQUEST_TIMEOUT_MS)
  let disconnected = 0
  api.setHandlers({ onUpdate() {}, onSessionState() {}, onRequestCancelled() {}, onConfigChanged() {}, onPermission: async () => ({ outcome: { outcome: 'cancelled' } }), onQuestion: async () => ({ cancelled: true }), onDisconnect: () => { disconnected++ } })
  const { agent, sent, reply } = await open(t)
  assert.equal(await api.connect(), agent, 'the wrapped agent is reused for the same connection')

  const stuck = agent.request('_monkeyai/session/queue', { sessionId: 's', action: 'add', text: 'PRIVATE_MESSAGE' })
  const prompt = agent.request(acp.methods.agent.session.prompt, { sessionId: 's', prompt: [] })
  await tick()
  assert.deepEqual(timers.delays(), [api.REQUEST_TIMEOUT_MS], 'session/prompt never arms a timeout')
  assert.deepEqual(diagnostics, [], 'pending requests do not write timeout logs')
  now += api.REQUEST_TIMEOUT_MS + 25
  timers.fire()
  await assert.rejects(stuck, (error: any) => error.message === 'acp_timeout' && error.name === 'AcpTimeoutError' && error.method === '_monkeyai/session/queue')
  assert.deepEqual(diagnostics, [{ method: '_monkeyai/session/queue', sessionId: 's', transport: 'local', timeoutMs: 30000, elapsedMs: 30025 }])
  assert.equal(disconnected, 0)
  assert.equal(await api.connect(), agent, 'a timeout keeps the connection')

  // 迟到的回复只是被忽略，不会再抛错；正常回复的请求会清掉自己的定时器
  reply('_monkeyai/session/queue', { queue: { paused: false, messages: [] } })
  const quick = agent.request(acp.methods.agent.session.list, {})
  await tick()
  assert.equal(timers.pending.size, 1)
  reply(acp.methods.agent.session.list, { sessions: [] })
  assert.deepEqual(await quick, { sessions: [] })
  assert.equal(timers.pending.size, 0)
  reply(acp.methods.agent.session.prompt, { stopReason: 'end_turn' })
  assert.deepEqual(await prompt, { stopReason: 'end_turn' })
  assert.equal(sent.filter((message) => message.method).length, 4)
  assert.equal(diagnostics.length, 1, 'late and successful replies do not add timeout logs')
})

test('missing or failing diagnostic hosts preserve the original ACP timeout', async t => {
  const cases: { name: string; report?: HostApi['reportAcpTimeout'] }[] = [
    { name: 'older host without diagnostics' },
    { name: 'synchronous host failure', report: () => { throw new Error('diagnostics unavailable') } },
    { name: 'rejected IPC call', report: async () => { throw new Error('diagnostics unavailable') } },
  ]
  for (const item of cases) await t.test(item.name, async t => {
    const { api, open } = service(item.report)
    t.after(() => api.disconnect())
    const timers = fakeTimers(t, delay => delay === api.REQUEST_TIMEOUT_MS)
    const { agent } = await open(t)
    const stuck = agent.request('_monkeyai/session/queue', { sessionId: 's', action: 'add', text: 'message' })
    const failed = assert.rejects(stuck, { name: 'AcpTimeoutError', message: 'acp_timeout', method: '_monkeyai/session/queue' })
    timers.fire()
    await failed
    await settle()
    assert.equal(await api.connect(), agent)
  })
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

test('只有同一导入的真实进度延长等待期限', async t => {
  const { api, open } = service()
  t.after(() => api.disconnect())
  const timers = fakeTimers(t, delay => delay === api.EXPERT_IMPORT_TIMEOUT_MS)
  const { agent, socket, reply } = await open(t)
  const method = '_monkeyai/resources/experts/import'
  const pending = agent.request(method, { progressId: 'current' })
  await tick()
  const original = [...timers.pending.keys()]
  const notify = async (progressId: string) => {
    socket.receive(JSON.stringify({ jsonrpc: '2.0', method: '_monkeyai/resources/experts/import_progress',
      params: { progressId, progress: { stage: 'skill', name: 'bid-fill', completed: 2, total: 6 } } }))
    await settle()
  }
  await notify('other')
  assert.deepEqual([...timers.pending.keys()], original)
  await notify('current')
  assert.equal(timers.pending.size, 1)
  assert.notDeepEqual([...timers.pending.keys()], original)
  reply(method, {})
  await pending
  assert.equal(timers.pending.size, 0)
})
