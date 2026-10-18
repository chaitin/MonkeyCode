/**
 * [INPUT]: 依赖终端业务服务、内存工作台存储和受控 ACP。
 * [OUTPUT]: 验证明确创建、恢复隔离及接管后迟到拒绝不会确认新输入。
 * [POS]: 客户端终端生命周期回归，不把组件挂载当作用户创建动作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { ClientContext } from '@agentclientprotocol/sdk'
import { TERMINAL_PROFILE, TERMINAL_SUBPROTOCOL, type TerminalOpen, type TerminalState } from '@monkeyai/protocol'
import { TerminalClient } from '../src/services/terminal/client.ts'
import { installFakeWebSocket, type FakeWebSocket } from './helpers/fake-websocket.ts'

const runtime = '11111111-1111-4111-8111-111111111111'
const endpoint = { httpBase: 'http://127.0.0.1:12345', token: 'test' }
const scope = { accountId: 'account', sessionId: 'session' }
const capability = { version: 1, profile: TERMINAL_PROFILE, runtimeInstanceId: runtime, maxTerminals: 8, maxAttachmentsPerTerminal: 4, maxInputBytes: 16384 }
const empty = (): TerminalState => ({ runtimeInstanceId: runtime, sessionId: 'session', slotRevision: 0, state: 'empty', deleting: false, cols: 0, rows: 0, initialSize: { cols: 0, rows: 0 }, firstSeq: 1, lastSeq: 0, controlGeneration: 0 })

function setup(lost = false) {
  let state = empty(), opens = 0
  const agent = { request: async (method: string, params: unknown) => {
    if (method.endsWith('/get')) return structuredClone(state)
    if (method.endsWith('/open')) {
      const input = params as TerminalOpen
      opens++; state = { ...state, ...input, state: 'running', slotRevision: input.expectedRevision + 1, initialSize: { cols: input.cols, rows: input.rows } }
      if (lost) throw new Error('acp_closed')
      return structuredClone(state)
    }
    throw new Error(method)
  } } as unknown as ClientContext
  const client = new TerminalClient(async () => endpoint)
  client.attach(agent, endpoint, capability)
  return { client, agent, opens: () => opens, state: () => structuredClone(state), setState: (value: TerminalState) => { state = value } }
}

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)) }
async function waitFor(predicate: () => boolean) {
  const until = Date.now() + 2000
  while (!predicate() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 1))
  assert.ok(predicate(), 'terminal transport made progress')
}
function memoryStorage(t: TestContext) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  const data = new Map<string, string>()
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) } })
  t.after(() => saved ? Object.defineProperty(globalThis, 'sessionStorage', saved) : Reflect.deleteProperty(globalThis, 'sessionStorage'))
  return data
}
async function accept(socket: FakeWebSocket, state: TerminalState) {
  socket.open(TERMINAL_SUBPROTOCOL)
  await waitFor(() => socket.sent.some(frame => frame.type === 'attach'))
  const request = socket.sent.find(frame => frame.type === 'attach')
  const id = crypto.randomUUID()
  socket.receive(JSON.stringify({ type: 'attached', ...state, attachmentId: id, controller: { attachmentId: id, name: 'Desktop' }, controlGeneration: 1, replayTo: state.lastSeq, viewId: request.viewId, viewGeneration: request.viewGeneration }))
  socket.receive(JSON.stringify({ type: 'replay_end', seq: state.lastSeq }))
  await settle()
  return request
}

test('new terminal identities start normally and concurrent restores share one connection', async t => {
  memoryStorage(t)
  const sockets = installFakeWebSocket(t)
  const fixture = setup(), entry = fixture.client.session(scope)
  t.after(() => fixture.client.detach())
  await entry.firstOpen()
  entry.show({ write: async () => {}, reset() {}, dispose() {} })
  const restoring = Promise.all([entry.resume(), entry.resume(), entry.resume()])
  await waitFor(() => sockets.length === 1)
  const first = await accept(sockets[0], fixture.state())
  await restoring
  assert.equal(first.viewGeneration, 1)
  assert.equal(new URL(sockets[0].url).search, '')
  assert.equal(entry.snapshot().phase, 'ready')

  const reconnecting = Promise.all([entry.resume(), entry.resume()])
  await waitFor(() => sockets.length === 2)
  const second = await accept(sockets[1], fixture.state())
  await reconnecting
  assert.equal(new URL(sockets[1].url).search, '?reattach=1')
  assert.equal(second.viewId, first.viewId)
  assert.equal(second.viewGeneration, 2)

  fixture.setState({ ...fixture.state(), state: 'closed', slotRevision: 3 })
  const creating = Promise.all([entry.create(), entry.create()])
  await waitFor(() => sockets.length === 3)
  const next = await accept(sockets[2], fixture.state())
  await creating
  assert.equal(fixture.opens(), 2)
  assert.notEqual(next.terminalId, first.terminalId)
  assert.notEqual(next.viewId, first.viewId)
  assert.equal(next.viewGeneration, 1)
  assert.equal(new URL(sockets[2].url).search, '')
})

test('malformed or cross-session saved creation parameters are discarded', async t => {
  const storage = memoryStorage(t), sockets = installFakeWebSocket(t)
  const key = 'monkeyai.terminal.' + JSON.stringify(['local', scope.accountId, scope.sessionId])
  const terminalId = crypto.randomUUID(), viewId = crypto.randomUUID()
  storage.set(key, JSON.stringify({ runtimeInstanceId: runtime, terminalId, viewId, viewGeneration: 100, pending: { sessionId: 'another', runtimeInstanceId: runtime, terminalId, expectedRevision: 0, cols: 80, rows: 24 } }))
  const fixture = setup(), entry = fixture.client.session(scope)
  t.after(() => fixture.client.detach())
  await entry.firstOpen()
  entry.show({ write: async () => {}, reset() {}, dispose() {} })
  await waitFor(() => sockets.length === 1)
  const request = await accept(sockets[0], fixture.state())
  assert.notEqual(request.terminalId, terminalId)
  assert.notEqual(request.viewId, viewId)
  assert.equal(request.viewGeneration, 1)
  assert.equal(fixture.opens(), 1)
})

test('a reloaded page remembers only unconfirmed input status and never replays its contents', async t => {
  const storage = memoryStorage(t), sockets = installFakeWebSocket(t)
  const fixture = setup(), first = fixture.client.session(scope)
  t.after(() => fixture.client.detach())
  await first.firstOpen()
  first.show({ write: async () => {}, reset() {}, dispose() {} })
  await waitFor(() => sockets.length === 1)
  await accept(sockets[0], fixture.state())
  const text = 'do-not-persist-or-replay-this-input'
  first.input(new TextEncoder().encode(text))
  assert.equal(sockets[0].sent.filter(frame => frame.type === 'input').length, 1)
  const serialized = [...storage.values()].join('')
  assert.ok(serialized.includes('"inputUnconfirmed":true'))
  assert.equal(serialized.includes(text) || serialized.includes(btoa(text)), false)
  fixture.client.detach()
  const restored = new TerminalClient(async () => endpoint)
  t.after(() => restored.detach())
  restored.attach(fixture.agent, endpoint, capability)
  const next = restored.session(scope)
  next.show({ write: async () => {}, reset() {}, dispose() {} })
  await waitFor(() => sockets.length === 2)
  await accept(sockets[1], fixture.state())
  assert.equal(next.snapshot().inputUnknown, true)
  assert.equal(next.snapshot().controlling, false)
  assert.equal(sockets[1].sent.filter(frame => frame.type === 'input').length, 0)
  next.acknowledgeInput()
  assert.equal(next.snapshot().controlling, true)
  assert.equal(next.snapshot().inputUnknown, false)
})

test('expired exited output is shown as a final state without attaching forever', async t => {
  const sockets = installFakeWebSocket(t), fixture = setup(), entry = fixture.client.session(scope)
  t.after(() => fixture.client.detach())
  fixture.setState({ ...empty(), state: 'closed', terminalId: crypto.randomUUID(), slotRevision: 3, cols: 80, rows: 24, initialSize: { cols: 80, rows: 24 }, firstSeq: 11, lastSeq: 10 })
  entry.show({ write: async () => {}, reset() {}, dispose() {} })
  await entry.resume()
  assert.equal(entry.snapshot().info?.state, 'closed')
  assert.equal(entry.snapshot().phase, 'idle')
  assert.equal(sockets.length, 0)
  assert.equal(fixture.opens(), 0)
})

test('automatic restore only queries; an explicit first open is consumed once', async () => {
  const fixture = setup(), entry = fixture.client.session(scope)
  await entry.resume()
  assert.equal(fixture.opens(), 0)
  await Promise.all([entry.firstOpen(), entry.firstOpen()])
  assert.equal(fixture.opens(), 1)
  await entry.resume(); await entry.firstOpen()
  assert.equal(fixture.opens(), 1)
  fixture.client.detach()
})

test('a lost open response is resolved by querying the original process', async () => {
  const fixture = setup(true), entry = fixture.client.session(scope)
  await entry.firstOpen()
  assert.equal(fixture.opens(), 1)
  assert.equal(entry.snapshot().info?.state, 'running')
  await entry.resume()
  assert.equal(fixture.opens(), 1)
  fixture.client.detach()
})

test('runtime restart never creates a replacement shell automatically', async () => {
  const fixture = setup(), entry = fixture.client.session(scope)
  await entry.firstOpen()
  const next = '22222222-2222-4222-8222-222222222222'
  fixture.setState({ ...empty(), runtimeInstanceId: next })
  fixture.client.attach(fixture.agent, endpoint, { ...capability, runtimeInstanceId: next })
  await entry.resume()
  assert.equal(entry.snapshot().stale, true)
  assert.equal(fixture.opens(), 1)
  fixture.client.detach()
})

test('an ACP quota envelope retains the business code and points to running terminals', async () => {
  const agent = { request: async (method: string) => {
    if (method.endsWith('/get')) return empty()
    throw Object.assign(new Error('Invalid params'), { code: -32602, data: { reason: 'terminal_limit_reached', resource: 'active_terminals' } })
  } } as unknown as ClientContext
  const client = new TerminalClient(async () => endpoint)
  client.attach(agent, endpoint, capability)
  const entry = client.session(scope)
  await entry.firstOpen().catch(error => entry.report(error))
  assert.equal(entry.snapshot().error, 'terminal_limit_reached')
  assert.equal(entry.snapshot().activeLimitReached, true)
  entry.report(Object.assign(new Error('Invalid params'), { code: -32602, data: { reason: 'terminal_limit_reached', resource: 'input_queue' } }))
  assert.equal(entry.snapshot().activeLimitReached, false, 'paste budget does not open process management')
  client.detach()
})

test('a delayed rejection from a previous control generation cannot clear new input', async t => {
  const storage = memoryStorage(t), sockets = installFakeWebSocket(t)
  const fixture = setup(), entry = fixture.client.session(scope)
  t.after(() => fixture.client.detach())
  await entry.firstOpen()
  entry.show({ write: async () => {}, reset() {}, dispose() {} })
  await waitFor(() => sockets.length === 1)
  const socket = sockets[0]!
  await accept(socket, fixture.state())
  const controller = entry.snapshot().info!.controller!
  entry.input(new TextEncoder().encode('old'))
  socket.receive(JSON.stringify({ type: 'control', controlGeneration: 2, controller: { attachmentId: crypto.randomUUID(), name: 'another' }, pending: false }))
  assert.equal(entry.snapshot().inputUnknown, true)
  entry.acknowledgeInput()
  entry.claim()
  socket.receive(JSON.stringify({ type: 'control', controlGeneration: 3, controller, pending: false }))
  entry.input(new TextEncoder().encode('new'))
  assert.deepEqual(socket.sent.filter(frame => frame.type === 'input').map(frame => frame.inputSeq), [1, 2])
  socket.receive(JSON.stringify({ type: 'error', requestType: 'input', code: 'terminal_control_changed', inputSeq: 1, writtenBytes: 0, outcomeUnknown: false }))
  await settle()
  assert.ok([...storage.values()].some(value => JSON.parse(value).inputUnconfirmed === true), 'old rejection did not confirm the new input')
  socket.receive(JSON.stringify({ type: 'input_ack', inputSeq: 2, writtenBytes: 3 }))
  await settle()
  assert.ok([...storage.values()].every(value => JSON.parse(value).inputUnconfirmed !== true))
  entry.input(new TextEncoder().encode('next'))
  assert.deepEqual(socket.sent.filter(frame => frame.type === 'input').map(frame => frame.inputSeq), [1, 2, 3])
  assert.equal(entry.snapshot().controlling, true)
})

test('the old cursor profile is not accepted as compatible', () => {
  const fixture = setup()
  fixture.client.attach(fixture.agent, endpoint, { ...capability, profile: 'xterm6-unicode15-v1' })
  assert.equal(fixture.client.snapshot(), null)
  fixture.client.detach()
})
