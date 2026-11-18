/**
 * [INPUT]: 依赖真实会话 store、控制通知和可延迟的状态详情。
 * [OUTPUT]: 验证文件增量保留且完整补读追上新改动、后台任务完成提醒、迟到详情不覆盖控制摘要、执行标识保护与账号隔离。
 * [POS]: 状态详情到界面的集成回归；异步正文不会重放结束事件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { methods, type SessionNotification } from '@agentclientprotocol/sdk'
import type { SessionHistoryPage, SessionStateDetails, SessionStateNotification, SessionFileChange } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
const page = (eventSeq: number): SessionHistoryPage => ({ session: { id: 's', cwd: '/w', mode: 'auto', status: 'running', executionId: 'execution', createdAt: '', updatedAt: '', files: [] }, messages: [], toolCalls: {}, olderCursor: null, newerCursor: 'older-range', eventSeq })
const details = (eventSeq: number): SessionStateDetails => ({ sessionId: 's', eventSeq, state: { files: [], tasks: [], plan: [], resourceIds: [], resourcePreferences: { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {} } } })
function fixture() {
  let handlers!: { onSessionState(value: SessionStateNotification): void; onUpdate(value: SessionNotification): void }
  let history = page(1)
  const pending: { resolve(value: SessionStateDetails): void; reject(error: Error): void }[] = []
  const agent = { request: async () => ({}) }
  const loader = createSourceLoader({
    '@/services/host': { host: {} },
    '@/services/acp': { methods, connect: async () => agent, disconnect() {}, setHandlers(value: typeof handlers) { handlers = value } },
    '@/services/acp/session-reads': { clientSessionReads: { stateAvailable: () => true, request: async (_: unknown, method: string) => {
      if (method === '_monkeyai/session/messages') return history
      assert.equal(method, '_monkeyai/session/state/get')
      return new Promise<SessionStateDetails>((resolve, reject) => pending.push({ resolve, reject }))
    } } },
  })
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  return { store: useSessions, handlers, pending, history: (value: SessionHistoryPage) => { history = value } }
}

test('file deltas survive a late detail response without losing files absent from the current view', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  const first: SessionFileChange = { path: '/w/first.md', operation: 'created', toolCallId: 'first', messageId: 'reply' }
  const changed = { ...first, path: '/w/new.md', toolCallId: 'write' }
  const unseen = { ...first, path: '/w/unseen.md', toolCallId: 'previous' }
  const initial = page(10)
  initial.newerCursor = null
  initial.session.files = [first]
  f.history(initial)
  await f.store.getState().open('s')
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 11, state: {}, stateDeferred: ['files'], finish: false })
  await tick()
  f.handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 'write', status: 'completed' }, _meta: { messageId: 'reply', eventSeq: 13, updateIndex: 0, fileChanges: [changed] } } as unknown as SessionNotification)
  const stale = details(11)
  stale.state.files = [first, unseen]
  f.pending[0].resolve(stale)
  await tick()
  assert.deepEqual(f.store.getState().views.s.files, [first, changed])
  assert.equal(f.pending.length, 2, 'the full read still has to catch up and fill unseen files')
  const fresh = details(13)
  fresh.state.files = [first, unseen, changed]
  f.pending[1].resolve(fresh)
  await tick()
  assert.deepEqual(f.store.getState().views.s.files, [first, unseen, changed])
  assert.equal(f.store.getState().views.s.stateError, undefined)
})

test('large task details cannot announce completion early or restore an old execution', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().open('s')
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 2, state: { status: 'running' }, finish: false })
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 3, state: { status: 'idle', executionId: null }, finish: true, stateDeferred: ['tasks', 'files'], taskSummary: { agentsRunning: true } })
  await tick()
  assert.equal(f.pending.length, 1)
  assert.equal(f.store.getState().notifications.length, 0)
  const result = details(3)
  result.state.tasks = [{ id: 'agent', type: 'agent', status: 'running', subject: 'work', background: true, toolCallId: 't', startedAt: 1 }]
  f.pending[0].resolve(result)
  await tick()
  assert.equal(f.store.getState().views.s.status, 'idle')
  assert.equal(f.store.getState().views.s.executionId, null)
  assert.equal(f.store.getState().notifications.length, 0)
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 4, state: { tasks: [] }, finish: false, taskSummary: { agentsRunning: false, settled: true } })
  assert.equal(f.store.getState().notifications.length, 1)
  assert.equal(f.store.getState().notifications[0].kind, 'success')
})

test('delayed task details cannot override a newer running-agent summary', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().open('s')
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 2, state: { cwd: '/w', status: 'running' }, finish: false })
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 3, state: {}, stateDeferred: ['tasks'], finish: false })
  await tick()
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 4, state: { status: 'idle' }, taskSummary: { agentsRunning: true }, finish: true })
  f.pending[0].resolve(details(3))
  await tick()
  assert.equal(f.pending.length, 2, 'task details must catch up with the control summary')
  const fresh = details(4)
  fresh.state.tasks = [{ id: 'agent', type: 'agent', status: 'running', subject: 'work', background: true, toolCallId: 't', startedAt: 1 }]
  f.pending[1].resolve(fresh)
  await tick()
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 5, state: { goal: null }, finish: false })
  assert.deepEqual(f.store.getState().notifications, [], 'the parent must keep waiting for the running agent')
  assert.equal(f.store.getState().sessions.find(session => session.id === 's')?.agentsRunning, true)
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 6, state: { tasks: [] }, taskSummary: { agentsRunning: false, settled: true }, finish: false })
  assert.deepEqual(f.store.getState().notifications.map(notice => notice.kind), ['success'])
})

test('failed details retain the current view; history retry clears the error and covers old packets', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await f.store.getState().open('s')
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 2, state: {}, finish: false, stateDeferred: ['files'] })
  await tick()
  f.pending[0].reject(new Error('session_read_failed'))
  await tick()
  assert.equal(f.store.getState().views.s.stateError, 'session_read_failed')
  const fresh = page(4); fresh.newerCursor = null
  fresh.session.files = [{ path: 'fresh.txt', operation: 'created', toolCallId: 't', messageId: 'm' }]
  f.history(fresh)
  await f.store.getState().showLatest('s')
  assert.equal(f.store.getState().views.s.stateError, undefined)
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 3, state: { files: [] }, finish: false })
  assert.equal(f.store.getState().views.s.files[0].path, 'fresh.txt')
})

test('account reset cannot be undone by a late detail body', async () => {
  const f = fixture()
  await f.store.getState().open('s')
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 2, state: {}, finish: false, stateDeferred: ['files'] })
  await tick()
  f.store.getState().reset()
  f.pending[0].resolve(details(2))
  await tick()
  assert.deepEqual(f.store.getState().views, {})
})
