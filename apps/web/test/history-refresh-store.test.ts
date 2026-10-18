/**
 * [INPUT]: 依赖真实会话 store、历史刷新协调器和可控历史应答。
 * [OUTPUT]: 验证超大正文刷新与后续实时增量的顺序、去重和阅读位置保护。
 * [POS]: 历史刷新通知到界面投影的接线回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { methods, type SessionNotification } from '@agentclientprotocol/sdk'
import type { SessionHistoryChangedNotification, SessionHistoryPage } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
const page = (text: string, eventSeq: number, newerCursor: string | null = null): SessionHistoryPage => ({ session: { id: 's', cwd: '/workspace', mode: 'auto', status: 'running', createdAt: '', updatedAt: '' }, messages: [{ id: 'a', role: 'assistant', at: 2, parts: [{ type: 'text', text }] }], toolCalls: {}, olderCursor: null, newerCursor, eventSeq })
function fixture() {
  let handlers!: { onHistoryChanged(value: SessionHistoryChangedNotification): void; onUpdate(value: SessionNotification): void }
  let read: () => Promise<SessionHistoryPage> = async () => page('initial', 1)
  let reads = 0
  const agent = { request: async (method: string) => { if (method === '_monkeyai/session/messages') { reads++; return read() }; return {} } }
  const loader = createSourceLoader({ '@/services/host': { host: {} }, '@/services/acp': { methods, connect: async () => agent, disconnect() {}, setHandlers(value: typeof handlers) { handlers = value } } })
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  return { store: useSessions, handlers, reads: () => reads, setReader: (value: typeof read) => { read = value } }
}

test('a large snapshot restores user and assistant order, then replays the later text exactly once', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().open('s')
  let resolve!: (value: SessionHistoryPage) => void
  f.setReader(() => new Promise(finish => { resolve = finish }))
  f.handlers.onHistoryChanged({ sessionId: 's', eventSeq: 10 })
  await tick()
  assert.equal(f.reads(), 2)
  f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'tail' } }, _meta: { eventSeq: 11, updateIndex: 0, messageId: 'a' } })
  const large = '完整👋'.repeat(300_000)
  const snapshot = page(large, 10)
  snapshot.messages.unshift({ id: 'u', role: 'user', at: 1, parts: [{ type: 'text', text: large }] })
  resolve(snapshot)
  await tick()
  const view = f.store.getState().views.s
  assert.deepEqual(view.messages.map(message => message.id), ['u', 'a'])
  assert.equal(view.messages[0].parts[0].type === 'text' && view.messages[0].parts[0].text, large)
  assert.equal(view.messages[1].parts[0].type === 'text' && view.messages[1].parts[0].text, large + 'tail')
  assert.equal(view.historySeq, 10)
  assert.equal(f.reads(), 2)
  f.handlers.onHistoryChanged({ sessionId: 's', eventSeq: 10 })
  await tick()
  assert.equal(f.reads(), 2, 'an already loaded revision does not trigger another read')
})

test('a refresh notification during navigation preserves the older range and leaves a new-message indicator', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().open('s')
  let resolve!: (value: SessionHistoryPage) => void
  f.setReader(() => new Promise(finish => { resolve = finish }))
  const navigation = f.store.getState().showTurn('s', 'older')
  await tick()
  f.handlers.onHistoryChanged({ sessionId: 's', eventSeq: 10 })
  resolve(page('old range', 9, 'back-to-tail'))
  await navigation
  await tick()
  assert.equal(f.reads(), 2)
  assert.equal(f.store.getState().views.s.newerCursor, 'back-to-tail')
  assert.equal(f.store.getState().views.s.newMessages, true)
})

test('account reset discards an in-flight body and a failed read leaves an explicit retry state', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().open('s')
  f.setReader(async () => { throw new Error('body unavailable') })
  f.handlers.onHistoryChanged({ sessionId: 's', eventSeq: 10 })
  await tick()
  assert.equal(f.store.getState().views.s.historyError, 'body unavailable')
  assert.equal(f.reads(), 2)
  let resolve!: (value: SessionHistoryPage) => void
  f.setReader(() => new Promise(finish => { resolve = finish }))
  f.handlers.onHistoryChanged({ sessionId: 's', eventSeq: 11 })
  await tick()
  f.store.getState().reset()
  resolve(page('late', 11))
  await tick()
  assert.deepEqual(f.store.getState().views, {})
})

test('an explicitly sent queued message still navigates to its accepted history identity', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  f.setReader(async () => page('old range', 1, 'back-to-tail'))
  await f.store.getState().open('s')
  await f.store.getState().queue({ sessionId: 's', action: 'sendNow', id: 'queued' })
  const accepted = page('reply', 10)
  accepted.messages.unshift({ id: 'accepted', queueMessageId: 'queued', role: 'user', at: 1, parts: [{ type: 'text', text: 'large accepted input' }] })
  f.setReader(async () => accepted)
  f.handlers.onHistoryChanged({ sessionId: 's', eventSeq: 10, messageId: 'accepted', queueMessageId: 'queued', steer: false })
  await tick()
  assert.equal(f.store.getState().views.s.newerCursor, null)
  assert.ok(f.store.getState().views.s.messages.some(message => message.id === 'accepted'))
})
