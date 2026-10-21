/**
 * [INPUT]: 依赖实际 ACP SDK、服务入口和可控 WebSocket。
 * [OUTPUT]: 验证连接、端点更新、通知隔离、账号切换与持久资源写入分流。
 * [POS]: ACP 客户端生命周期回归；操作存储保持按需打开。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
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
import { createSourceLoader } from './helpers/load-source.ts'
import type { ClientOperation } from '../src/services/acp/operation-storage'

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
  let endpoint = async (_rejectedToken?: string): Promise<protocol.RuntimeEndpoint | null> => RUNTIME
  const module = { exports: {} as any }
  const records = new Map<string, ClientOperation>()
  const actual = createSourceLoader({})
  const storage = actual.load(actual.source('services/acp/operation-storage.ts'))
  const host = { getRuntimeEndpoint: (rejectedToken?: string) => endpoint(rejectedToken) }
  const loader = createSourceLoader({ '@/services/host': { host }, './operation-storage': { ...storage, IndexedOperationStorage: class {
    async list(target: protocol.DeviceIdentity) { return [...records.values()].filter(entry => protocol.deviceKey(entry.target) === protocol.deviceKey(target)).map(entry => structuredClone(entry)) }
    async put(entry: ClientOperation) { records.set(entry.key, structuredClone(entry)) }
    async remove(key: string) { records.delete(key) }
  } } })
  const operations = loader.load(loader.source('services/acp/operations.ts')) as typeof import('../src/services/acp/operations')
  const uploads = loader.load(loader.source('services/acp/uploads.ts')) as typeof import('../src/services/acp/uploads')
  const files = loader.load(loader.source('services/acp/files.ts')) as typeof import('../src/services/acp/files')
  const references = loader.load(loader.source('services/acp/file-references.ts')) as typeof import('../src/services/acp/file-references')
  const directories = loader.load(loader.source('services/acp/directories.ts')) as typeof import('../src/services/acp/directories')
  const sessionReads = loader.load(loader.source('services/acp/session-reads.ts')) as typeof import('../src/services/acp/session-reads')
  const configReads = loader.load(loader.source('services/acp/config-reads.ts')) as typeof import('../src/services/acp/config-reads')
  const interactionReads = loader.load(loader.source('services/acp/interaction-reads.ts')) as typeof import('../src/services/acp/interaction-reads')
  const resourceWrites = loader.load(loader.source('services/acp/resource-writes.ts')) as typeof import('../src/services/acp/resource-writes')
  const terminals = loader.load(loader.source('services/terminal/index.ts')) as typeof import('../src/services/terminal/index')
  new Function('require', 'exports', 'module', code)(
    (id: string) => {
      if (id === '@agentclientprotocol/sdk') return acp
      if (id === './websocket-stream') return websocketStream
      if (id === './operations') return operations
      if (id === './uploads') return uploads
      if (id === './files') return files
      if (id === './file-references') return references
      if (id === './directories') return directories
      if (id === './session-reads') return sessionReads
      if (id === './config-reads') return configReads
      if (id === './interaction-reads') return interactionReads
      if (id === './resource-writes') return resourceWrites
      if (id === '../terminal/index.ts') return terminals
      if (id === '@/services/host') return { host }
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
    records,
    operations,
    sessionReads,
    interactionReads,
    terminals,
    setEndpoint: (fn: typeof endpoint) => { endpoint = fn },
  }
}

/** 让 socket 打开并应答 initialize */
async function accept(socket: FakeWebSocket, operations?: protocol.OperationSupport, sessionReads = false, interactionReads = false, resourceWrites = false) {
  socket.open()
  await settle()
  const initialize = socket.sent.find((message) => message.method === 'initialize')
  assert.ok(initialize)
  socket.receive(JSON.stringify({ jsonrpc: '2.0', id: initialize.id, result: { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: { _meta: { ...(operations ? { operations } : {}), ...(sessionReads ? { sessionReads: { version: 1, maxBytes: 256 * 1024 * 1024 } } : {}), ...(interactionReads ? { interactionReads: { version: 1, maxBytes: 256 * 1024 * 1024 } } : {}), ...(resourceWrites ? { resourceWrites: { version: 1, maxBytes: 64 * 1024 * 1024, kinds: ['rule', 'skill', 'expert'] } } : {}) } } } }))
  return initialize
}

function counting(f: ReturnType<typeof fixture>) {
  const state = { disconnected: 0 }
  f.service.setHandlers({ onUpdate() {}, onSessionState() {}, onRequestCancelled() {}, onConfigChanged() {}, onPermission: async () => ({ outcome: { outcome: 'cancelled' } }), onQuestion: async () => ({ cancelled: true }), onDisconnect: () => { state.disconnected++ } })
  return state
}

test('oversized remote configuration and notification requests preserve the ACP connection', async t => {
  const f = fixture(t), state = counting(f)
  const target: protocol.DeviceTarget = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay', name: 'Win' }
  f.setEndpoint(async () => ({ httpBase: `https://relay.test/api/v1/endpoints/${target.machineId}/proxy/`, token: 'secret', target }))
  const connecting = f.service.connect()
  await settle()
  await accept(f.sockets[0])
  const agent = await connecting, socket = f.sockets[0]
  const params = { rules: [{ content: '中'.repeat(360_000) }] }
  await assert.rejects(agent.request('_monkeyai/config/rules/set', params), /remote_request_too_large/)
  await assert.rejects(agent.notify('_monkeyai/config/rules/set', params), /remote_request_too_large/)
  assert.equal(socket.sent.length, 1, 'only initialize reached the socket')
  assert.equal(state.disconnected, 0)
  assert.equal(await f.service.connect(), agent)
  const next = agent.request('session/list', {})
  await settle()
  const request = socket.sent.find(message => message.method === 'session/list')!
  socket.receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { sessions: [] } }))
  assert.deepEqual(await next, { sessions: [] })
})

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

test('remote ACP negotiation binds history reads to HTTP and disconnect invalidates them', { timeout: 10_000 }, async t => {
  const f = fixture(t)
  const target: protocol.DeviceTarget = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay', name: 'Win' }
  f.setEndpoint(async () => ({ httpBase: 'https://control.test/proxy/', token: 'ticket', target }))
  const connecting = f.service.connect()
  await settle()
  const initialized = await accept(f.sockets[0], undefined, true)
  assert.equal(initialized.params.clientCapabilities._meta.historyHTTP, true)
  assert.equal(initialized.params.clientCapabilities._meta.queueHTTP, true)
  assert.equal(initialized.params.clientCapabilities._meta.historyRefresh, true)
  assert.equal(initialized.params.clientCapabilities._meta.configHTTP, true)
  assert.equal(initialized.params.clientCapabilities._meta.stateHTTP, true)
  assert.equal(initialized.params.clientCapabilities._meta.interactionHTTP, true)
  const agent = await connecting
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL) => {
    assert.equal(String(url), 'https://control.test/proxy/read/session')
    return Response.json({ target: { serverId: target.serverId, userId: target.userId, machineId: target.machineId }, result: { session: { id: 's' }, messages: [] } })
  })
  const reads = f.sessionReads.clientSessionReads
  assert.deepEqual(await reads.request(agent, '_monkeyai/session/messages', { sessionId: 's' }), { session: { id: 's' }, messages: [] })
  assert.equal(f.sockets[0].sent.some(message => message.method === '_monkeyai/session/messages'), false)
  f.sockets[0].remoteClose()
  await settle()
  await assert.rejects(reads.request(agent, '_monkeyai/session/messages', { sessionId: 's' }), /session_reads_unavailable/)
})

test('the ACP SDK receives an interaction reference and reads its body on the bound data endpoint', { timeout: 10_000 }, async t => {
  const f = fixture(t)
  const target: protocol.DeviceTarget = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay', name: 'Win' }
  const reference: protocol.InteractionReference = { sessionId: 's', requestId: 'r', interactionVersion: '10000000-0000-4000-8000-000000000004', deliveryId: '10000000-0000-4000-8000-000000000005', kind: 'permission' }
  f.setEndpoint(async () => ({ httpBase: 'https://control.test/proxy/', token: 'ticket', target }))
  const body = { ...reference, params: { sessionId: 's', toolCall: { toolCallId: 'tool', rawInput: { content: 'full body' } }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }], _meta: { requestId: 'r', interactionVersion: reference.interactionVersion, answerMethod: '_monkeyai/session/interaction/answer' } } }
  let received: unknown
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL) => { assert.equal(String(url), 'https://control.test/proxy/read/interaction'); return Response.json({ target: { serverId: target.serverId, userId: target.userId, machineId: target.machineId }, result: body }) })
  f.service.setHandlers({ onUpdate() {}, onSessionState() {}, onRequestCancelled() {}, onConfigChanged() {}, onDisconnect() {}, onPermission: async () => ({ outcome: { outcome: 'cancelled' } }), onQuestion: async () => ({ cancelled: true }), onInteractionRequest: async ref => {
    received = await f.interactionReads.clientInteractionReads.read(ref, new AbortController().signal)
    return { _meta: { abandoned: true } }
  } })
  const connecting = f.service.connect()
  await settle()
  await accept(f.sockets[0], undefined, false, true)
  await connecting
  f.sockets[0].receive(JSON.stringify({ jsonrpc: '2.0', id: 'interaction', method: '_monkeyai/session/interaction/request', params: reference }))
  await settle()
  assert.deepEqual(received, body)
  const reply = f.sockets[0].sent.find(value => value.id === 'interaction')
  assert.deepEqual(reply?.result, { _meta: { abandoned: true } })
})

test('a remote window persists its operation before ACP submission and reconnects by querying that ID', { timeout: 10_000 }, async t => {
  const f = fixture(t)
  const target: protocol.DeviceTarget = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay', name: 'Win' }
  const support: protocol.OperationSupport = { version: 1, methods: ['session/new', '_monkeyai/session/queue'], queueActions: ['add', 'sendNow'] }
  f.setEndpoint(async () => ({ httpBase: 'https://control.test/api/v1/endpoints/win/proxy', token: 'short-ticket', target }))
  const connected = f.service.connect()
  await settle()
  await accept(f.sockets[0], support)
  const agent = await connected
  const creation = f.operations.requestWithRecovery(agent, 'session/new', { cwd: '' })
  const rejected = assert.rejects(creation, /outcome_unknown/)
  await settle()
  const sent = f.sockets[0].sent.find(message => message.method === 'session/new')!
  assert.ok(sent)
  const entry = [...f.records.values()][0]
  assert.equal(sent.params._meta.operationId, entry.operationId)
  assert.equal(entry.target.machineId, target.machineId)
  assert.equal(JSON.stringify(entry).includes('short-ticket'), false)
  f.sockets[0].remoteClose()
  await rejected
  const reconnected = f.service.connect()
  await settle()
  await accept(f.sockets[1], support)
  await reconnected
  await settle()
  const query = f.sockets[1].sent.find(message => message.method === '_monkeyai/operations/get')!
  assert.ok(query)
  assert.equal(query.params.operationId, entry.operationId)
  f.sockets[1].receive(JSON.stringify({ jsonrpc: '2.0', id: query.id, result: { version: 1, operationId: entry.operationId, method: 'session/new', target: entry.target, state: 'completed', sessionId: 'created-before-disconnect', result: { sessionId: 'created-before-disconnect' } } }))
  await settle()
  assert.equal(f.sockets[1].sent.some(message => message.method === 'session/new'), false)
  assert.equal(f.operations.clientOperations.getSnapshot().entries[0].sessionId, 'created-before-disconnect')
})

test('negotiated resource writes use the data endpoint after persistence and leave ACP responsive', { timeout: 10_000 }, async t => {
  const f = fixture(t)
  const target: protocol.DeviceTarget = { serverId: crypto.randomUUID(), userId: crypto.randomUUID(), machineId: crypto.randomUUID(), transport: 'relay', name: 'Win' }
  const receipt = { kind: 'rule', resourceId: crypto.randomUUID(), etag: '"1"' }
  f.setEndpoint(async () => ({ httpBase: 'https://control.test/proxy/', token: 'ticket', target }))
  let finish!: () => void
  const hold = new Promise<void>(resolve => { finish = resolve })
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), 'https://control.test/proxy/write/resource')
    const record = [...f.records.values()][0]
    assert.equal(record.state, 'pending')
    assert.equal(JSON.parse(String(init?.body)).params._meta.operationId, record.operationId)
    await hold
    return Response.json({ target: { serverId: target.serverId, userId: target.userId, machineId: target.machineId }, result: receipt })
  })
  const connecting = f.service.connect()
  await settle()
  await accept(f.sockets[0], { version: 1, methods: ['_monkeyai/resources/save'] }, false, false, true)
  const agent = await connecting
  const saving = f.operations.requestWithRecovery(agent, '_monkeyai/resources/save', { kind: 'rule', input: { name: 'rule', content: 'x'.repeat(3 * 1024 * 1024) } })
  await settle()
  const listing = agent.request('session/list', {})
  await settle()
  const request = f.sockets[0].sent.find(value => value.method === 'session/list')!
  assert.ok(request)
  f.sockets[0].receive(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { sessions: [] } }))
  assert.deepEqual(await listing, { sessions: [] })
  assert.equal(f.sockets[0].sent.some(value => value.method === '_monkeyai/resources/save'), false)
  finish()
  const result = await saving
  assert.deepEqual(result, receipt)
  await f.operations.acknowledgeOperation(result)
  assert.equal(f.records.size, 0)
})


test('a remote handshake retries once with a revalidated ticket and bounds repeated failures', async t => {
  const f = fixture(t)
  t.mock.method(console, 'warn', () => {})
  const target: protocol.DeviceTarget = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay', name: 'remote' }
  const requested: (string | undefined)[] = []
  f.setEndpoint(async rejected => {
    requested.push(rejected)
    return { ...RUNTIME, target, token: requested.length === 1 ? 'old-ticket' : 'new-ticket' }
  })
  const connecting = f.service.connect()
  await settle()
  f.sockets[0].fail()
  await settle()
  assert.deepEqual(requested, [undefined, 'old-ticket'])
  await accept(f.sockets[1])
  await connecting
  f.service.disconnect()
  requested.length = 0
  const failed = assert.rejects(f.service.connect(), /runtime_unavailable/)
  await settle(); f.sockets[2].fail()
  await settle(); f.sockets[3].fail()
  await failed
  assert.deepEqual(requested, [undefined, 'old-ticket'], 'a changing ticket cannot create an unbounded handshake loop')
})
