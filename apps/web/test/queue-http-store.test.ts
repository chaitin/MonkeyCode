/**
 * [INPUT]: 依赖真实会话 store、队列读取协调器和可控 ACP/HTTP 应答。
 * [OUTPUT]: 验证准备就绪不报完成、迟到快照不抹掉执行结果，以及读取失败与账号切换。
 * [POS]: 数据通道到界面的接线回归；已确认发送不会因读取失败重发。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { methods } from '@agentclientprotocol/sdk'
import type { SessionQueueResponse, SessionStateNotification } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const snapshot = (eventSeq: number): SessionQueueResponse => ({ sessionId: 's', eventSeq, queue: { paused: true, messages: [{ id: 'message', text: 'accepted', attachments: [] }] } })
const tick = () => new Promise(resolve => setImmediate(resolve))

function fixture() {
  let handlers!: { onSessionState(value: SessionStateNotification): void }
  const requests: unknown[] = []
  let reads = 0
  let load: () => Promise<SessionQueueResponse> = async () => snapshot(10)
  const agent = { request: async (method: string, params: unknown) => { requests.push([method, params]); return { sessionId: 's', queueChanged: true, eventSeq: 10 } } }
  const loader = createSourceLoader({
    '@/services/host': { host: {} },
    '@/services/acp': { methods, connect: async () => agent, disconnect() {}, setHandlers(value: typeof handlers) { handlers = value } },
    '@/services/acp/session-reads': { clientSessionReads: { stateAvailable: () => false, request: async (_: unknown, method: string, params: unknown) => {
      assert.equal(method, '_monkeyai/session/queue')
      assert.deepEqual(params, { sessionId: 's', action: 'get' })
      reads++; return load()
    } } },
  })
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  return { store: useSessions, handlers, requests, reads: () => reads, setLoad: (value: typeof load) => { load = value } }
}

test('a queue control receipt loads its body and later notifications update the same view without RPC writes', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().queue({ sessionId: 's', action: 'get' })
  assert.deepEqual(f.store.getState().views.s.queue, snapshot(10).queue)
  f.setLoad(async () => snapshot(12))
  f.handlers.onSessionState({ sessionId: 's', state: {}, finish: false, eventSeq: 12, queueChanged: true })
  await tick()
  assert.equal(f.store.getState().views.s.queueSeq, 12)
  assert.equal(f.requests.length, 1)
  assert.equal(f.reads(), 2)
  f.handlers.onSessionState({ sessionId: 's', state: {}, finish: false, eventSeq: 11, queueChanged: true })
  await tick()
  assert.equal(f.reads(), 2, 'old invalidation cannot trigger another query')
})

test('a failed body read preserves the successful submission; explicit refresh still reports the error', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  f.setLoad(async () => { throw new Error('offline') })
  await f.store.getState().queue({ sessionId: 's', action: 'add', id: 'message', text: 'accepted' })
  assert.equal(f.requests.length, 1, 'successful write is not repeated')
  assert.ok(f.store.getState().views.s.queueError)
  await assert.rejects(f.store.getState().queue({ sessionId: 's', action: 'get' }), /offline/)
})

test('HTTP preparation snapshots do not announce completion when the engine becomes ready', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().queue({ sessionId: 's', action: 'get' })
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 11, state: { status: 'idle' }, finish: false })
  f.setLoad(async () => ({ ...snapshot(12), queue: { ...snapshot(12).queue, submittingId: 'message', preparing: true, inputStage: 'session' } }))
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 12, state: {}, finish: false, queueChanged: true })
  await tick()
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 13, state: { goal: null }, finish: false })
  assert.deepEqual(f.store.getState().notifications, [])
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 14, state: { status: 'running' }, finish: false })
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 15, state: { status: 'idle' }, finish: true })
  assert.deepEqual(f.store.getState().notifications.map(notice => notice.kind), ['success'])
})

for (const status of ['idle', 'error'] as const) {
  test(`a delayed preparation body cannot erase a newer ${status} result`, async t => {
    const f = fixture()
    t.after(() => f.store.getState().reset())
    await f.store.getState().queue({ sessionId: 's', action: 'get' })
    f.handlers.onSessionState({ sessionId: 's', eventSeq: 11, state: { status: 'running' }, finish: false })
    let resolve!: (value: SessionQueueResponse) => void
    f.setLoad(() => new Promise(done => { resolve = done }))
    f.handlers.onSessionState({ sessionId: 's', eventSeq: 12, state: {}, finish: false, queueChanged: true })
    await tick()
    f.handlers.onSessionState({ sessionId: 's', eventSeq: 13, state: { status }, finish: true })
    const expected = [status === 'idle' ? 'success' : 'error']
    assert.deepEqual(f.store.getState().notifications.map(notice => notice.kind), expected)
    resolve({ ...snapshot(12), queue: { ...snapshot(12).queue, submittingId: 'message', preparing: true, inputStage: 'session' } })
    await tick()
    assert.deepEqual(f.store.getState().notifications.map(notice => notice.kind), expected)
  })
}

test('a dispatching input is not a new preparation after the execution settles', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().queue({ sessionId: 's', action: 'get' })
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 11, state: { status: 'running' }, finish: false })
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 12, state: { status: 'error' }, finish: true })
  f.setLoad(async () => ({ ...snapshot(12), queue: { ...snapshot(12).queue, submittingId: 'message', dispatchingId: 'message' } }))
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 12, state: {}, finish: false, queueChanged: true })
  await tick()
  assert.deepEqual(f.store.getState().notifications.map(notice => notice.kind), ['error'])
})

test('a body arriving after account reset cannot recreate the old queue', async () => {
  const f = fixture()
  let finish!: (value: SessionQueueResponse) => void
  f.setLoad(() => new Promise(resolve => { finish = resolve }))
  const pending = f.store.getState().queue({ sessionId: 's', action: 'get' })
  await tick()
  assert.equal(f.reads(), 1)
  f.store.getState().reset()
  finish(snapshot(10))
  await pending
  assert.deepEqual(f.store.getState().views, {})
})
