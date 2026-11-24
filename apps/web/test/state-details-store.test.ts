/**
 * [INPUT]: 依赖真实会话 store、控制通知和可延迟的状态详情。
 * [OUTPUT]: 验证文件增量保留且完整补读追上新改动、后台任务完成提醒、迟到详情不覆盖控制摘要、执行标识保护与账号隔离。
 * [POS]: 状态详情到界面的集成回归；异步正文不会重放结束事件。
 * 验证历史、补读与通知共用任务修订，覆盖旧端详情失效、视图回收和重开。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { methods, type SessionNotification } from '@agentclientprotocol/sdk'
import type { SessionHistoryPage, SessionStateDetails, SessionStateNotification, SessionFileChange } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'
import { sessionTaskActivity } from '../src/features/sessions/session-status.ts'
import type { SessionTask } from '@monkeyai/protocol'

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
  const { useSessions, MAX_INACTIVE_VIEWS } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  return { store: useSessions, handlers, pending, maxInactive: MAX_INACTIVE_VIEWS, history: (value: SessionHistoryPage) => { history = value } }
}

const upload: SessionTask = { id: 'upload', type: 'process', status: 'running', subject: '上传安装包', background: true, toolCallId: 'tool', startedAt: 1 }
const taskFlags = (running: boolean) => ({ agentsRunning: false, processesRunning: running })
async function openIdle(f: ReturnType<typeof fixture>, tasks: SessionTask[]) {
  const initial = page(20)
  Object.assign(initial.session, { status: 'idle', executionId: null, tasks })
  f.handlers.onSessionState({ sessionId: 's', state: { cwd: '/w', status: 'idle' }, eventSeq: 1, finish: false })
  f.history(initial)
  await f.store.getState().open('s')
}

test('历史和补读都保护已确认的任务修订，旧通知仍可更新独立字段', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await openIdle(f, [])
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 19, finish: false, state: { title: '另一字段', tasks: [upload] }, taskSummary: taskFlags(true) })
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 20, finish: false, state: {}, stateDeferred: ['tasks'], taskSummary: taskFlags(true) })
  assert.equal(f.store.getState().views.s.title, '另一字段')
  assert.deepEqual(f.store.getState().views.s.tasks, [])
  assert.equal(f.store.getState().sessions[0].processesRunning, false)
  await tick()
  assert.equal(f.pending.length, 0)

  f.handlers.onSessionState({ sessionId: 's', eventSeq: 21, finish: false, state: {}, stateDeferred: ['tasks'], taskSummary: taskFlags(true) })
  await tick()
  const result = details(24)
  result.state.tasks = [upload]
  f.pending[0].resolve(result)
  await tick()
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 23, finish: false, state: { tasks: [] }, taskSummary: taskFlags(false) })
  // 即使随后到达的历史页自身较旧，也不能撤销已补齐的任务。
  await f.store.getState().showLatest('s')
  assert.deepEqual(f.store.getState().views.s.tasks, [upload])
  assert.equal(f.store.getState().sessions[0].processesRunning, true)
})

test('补读中按控制摘要展示后台类型，详情失败保留已确认的结束状态', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await openIdle(f, [])
  const activity = () => {
    const state = f.store.getState()
    return sessionTaskActivity(state.views.s, state.sessions[0])
  }
  const defer = (eventSeq: number, running: boolean) => f.handlers.onSessionState({ sessionId: 's', eventSeq, finish: false, state: {}, stateDeferred: ['tasks'], taskSummary: taskFlags(running) })
  defer(21, true)
  assert.deepEqual(activity(), { status: 'backgroundCommands', counts: null })
  await tick()
  const result = details(21)
  result.state.tasks = [upload, { ...upload, id: 'second' }]
  f.pending[0].resolve(result)
  await tick()
  assert.deepEqual(activity(), { status: 'backgroundCommands', counts: { process: 2, agent: 0 } })
  defer(22, true)
  assert.deepEqual(activity(), { status: 'backgroundCommands', counts: null })
  defer(23, false)
  assert.deepEqual(activity(), { status: null, counts: null })
  await tick()
  f.pending[1].reject(new Error('session_read_failed'))
  await tick()
  assert.equal(f.store.getState().views.s.stateError, 'session_read_failed')
  assert.deepEqual(activity(), { status: null, counts: null })
  const retry = page(23)
  retry.session.status = 'idle'
  f.history(retry)
  await f.store.getState().showLatest('s')
  assert.deepEqual(activity(), { status: null, counts: { process: 0, agent: 0 } })
  assert.equal(f.store.getState().views.s.stateError, undefined)
})

test('旧运行时的任务清单失效时，已回收的会话清除推断标记，重开后恢复准确状态', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await openIdle(f, [upload])
  for (let i = 0; i <= f.maxInactive; i++) {
    const other = page(1)
    other.session.id = 'other-' + i
    f.history(other)
    await f.store.getState().open(other.session.id)
  }
  assert.equal(f.store.getState().views.s, undefined)
  assert.equal(f.store.getState().sessions[0].processesRunning, true)
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 21, finish: false, state: {}, stateDeferred: ['tasks'], taskSummary: { agentsRunning: false, settled: true } })
  assert.equal(f.store.getState().sessions[0].processesRunning, undefined)
  await tick()
  assert.equal(f.pending.length, 0)
  f.history(page(21))
  await f.store.getState().open('s')
  assert.equal(f.store.getState().sessions[0].processesRunning, false)
})

test('已缓存会话收到纯摘要后补回同修订清单', async t => {
  const f = fixture()
  t.after(() => f.store.getState().reset())
  await openIdle(f, [upload])
  f.handlers.onSessionState({ sessionId: 's', eventSeq: 21, finish: false, state: { status: 'idle' }, taskSummary: taskFlags(false) })
  await tick()
  assert.equal(f.pending.length, 1)
  assert.ok(f.store.getState().views.s.tasksDeferred)
  f.pending[0].resolve(details(21))
  await tick()
  assert.equal(f.store.getState().views.s.tasksDeferred, undefined)
  assert.deepEqual(f.store.getState().views.s.tasks, [])
})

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
