/**
 * [INPUT]: 依赖真实会话 store、受限历史缓冲和可延迟的历史页。
 * [OUTPUT]: 验证超限后拒绝旧快照、沿原游标追赶、保留正文和有限重试。
 * [POS]: 历史缓冲到会话界面的集成回归；控制连接和任务不因溢出中断。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { methods, type SessionNotification } from '@agentclientprotocol/sdk'
import type { SessionHistoryPage } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
const page = (text: string, eventSeq: number): SessionHistoryPage => ({ session: { id: 's', cwd: '/workspace', mode: 'auto', status: 'running', createdAt: '', updatedAt: '' }, messages: [{ id: 'a', role: 'assistant', at: 1, parts: [{ type: 'text', text }] }], toolCalls: {}, eventSeq, olderCursor: null, newerCursor: null })

function fixture() {
  let handlers!: { onUpdate(value: SessionNotification): void }
  let reads = 0, disconnected = 0
  const pending: { params: unknown; resolve(value: SessionHistoryPage): void }[] = []
  const actualLoader = createSourceLoader({})
  const actual = actualLoader.load(actualLoader.source('features/sessions/history-buffer.ts')) as typeof import('../src/features/sessions/history-buffer')
  let buffers!: InstanceType<typeof actual.HistoryBuffers>
  const agent = { request: async (method: string, params: unknown) => {
    if (method !== '_monkeyai/session/messages') return {}
    if (++reads === 1) return page('start', 0)
    return new Promise<SessionHistoryPage>(resolve => { pending.push({ params, resolve }) })
  } }
  const loader = createSourceLoader({
    '@/services/host': { host: {} },
    '@/services/acp': { methods, connect: async () => agent, disconnect() { disconnected++ }, setHandlers(value: typeof handlers) { handlers = value } },
    './history-buffer': { ...actual, HistoryBuffers: class extends actual.HistoryBuffers { constructor() { super({ viewEvents: 2, totalEvents: 4 }); buffers = this } } },
  })
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  const update = (seq: number) => handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: String(seq) } }, _meta: { eventSeq: seq, updateIndex: 0, messageId: 'a' } })
  return { store: useSessions, pending, update, buffers, disconnected: () => disconnected }
}
const text = (f: ReturnType<typeof fixture>) => f.store.getState().views.s.messages.map(message => message.parts.map(part => part.type === 'text' ? part.text : '').join('')).join('')

test('overflow rejects the stale page and applies a covering snapshot plus its exact newer suffix', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().open('s')
  const loading = f.store.getState().showLatest('s')
  await tick()
  for (let seq = 1; seq <= 6; seq++) f.update(seq)
  assert.equal(f.buffers.usage().events, 2)
  f.pending[0].resolve(page('invalid old page', 2))
  await tick()
  assert.equal(f.pending.length, 2)
  assert.equal(text(f).includes('invalid old page'), false)
  assert.deepEqual(f.pending[1].params, f.pending[0].params)
  f.pending[1].resolve(page('start12345', 5))
  await loading
  assert.equal(text(f), 'start123456')
  assert.equal(f.store.getState().views.s.historyError, undefined)
  assert.deepEqual(f.buffers.usage(), { bytes: 0, events: 0 })
})

test('repeated overflow stops after three reads, retains live content and allows an explicit retry', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().open('s')
  const loading = f.store.getState().showTurn('s', 'requested-cursor')
  await tick()
  for (let attempt = 0; attempt < 3; attempt++) {
    for (let step = 1; step <= 3; step++) f.update(attempt * 3 + step)
    f.pending[attempt].resolve(page('must not replace the view', 0))
    await tick()
  }
  await loading
  assert.equal(f.pending.length, 3)
  assert.ok(f.pending.every(read => JSON.stringify(read.params) === JSON.stringify(f.pending[0].params)))
  assert.equal((f.pending[0].params as { cursor: string }).cursor, 'requested-cursor')
  assert.equal(text(f), 'start123456789')
  assert.equal(f.store.getState().views.s.historyError, 'history_sync_overflow')
  assert.equal(f.disconnected(), 0)
  assert.deepEqual(f.buffers.usage(), { bytes: 0, events: 0 })
  const retry = f.store.getState().showLatest('s')
  await tick()
  f.pending[3].resolve(page('complete', 9))
  await retry
  assert.equal(text(f), 'complete')
  assert.equal(f.store.getState().views.s.historyError, undefined)
})

test('account reset releases the buffered bodies and cannot restart an old failed read', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  const loading = f.store.getState().showLatest('s')
  await tick()
  f.update(1); f.update(2); f.update(3)
  f.store.getState().reset()
  assert.deepEqual(f.buffers.usage(), { bytes: 0, events: 0 })
  f.pending[0].resolve(page('late', 0))
  await loading
  assert.equal(f.pending.length, 1)
  assert.deepEqual(f.store.getState().views, {})
})
