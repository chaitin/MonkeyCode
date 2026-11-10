/**
 * [INPUT]: 依赖真实状态事件投影、提醒协调器和可控队列快照。
 * [OUTPUT]: 验证准备就绪不报完成、准备失败仍提醒，以及队列、缓存与后台任务的交错。目标停止与运行摘要交错时不报完成，后续普通对话仍正常提醒。
 * [POS]: 会话通知状态边界回归；页面切换由 session-notifications.test.ts 验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionStateNotification } from '@monkeyai/protocol'
import type { AttentionState } from '../src/features/sessions/attention'
import type { SessionSummary } from '../src/features/sessions/types'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture(status: SessionSummary['status'] = 'idle') {
  const loader = createSourceLoader({})
  const { createAttention } = loader.load(loader.source('features/sessions/attention.ts')) as typeof import('../src/features/sessions/attention')
  const { createStateEvents } = loader.load(loader.source('features/sessions/state-events.ts')) as typeof import('../src/features/sessions/state-events')
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts')) as typeof import('../src/features/sessions/transcript')
  const state: AttentionState = { views: { s: { ...emptyView('s', '/workspace'), status } }, attention: {}, notifications: [], notificationScope: null }
  let summary: SessionSummary = { id: 's', cwd: '/workspace', title: '', status, updatedAt: '' }
  let revision = 0, notice = 0, cancellations = 0
  const attention = createAttention({ get: () => state, set: update => Object.assign(state, update(state)), nextId: () => String(++notice), cancelInteractions: () => { cancellations++ } })
  const apply = createStateEvents({
    view: id => state.views[id], summary: () => summary, add() {}, buffer() {}, queue() {}, refresh() {}, attention,
    patchView: (id, update) => { if (state.views[id]) state.views[id] = update(state.views[id]) },
    patchSummary: (_, update) => { summary = { ...summary, ...update } },
  })
  const emit = (value: Partial<SessionStateNotification>, replay = false) => apply({ sessionId: 's', state: {}, eventSeq: ++revision, finish: false, ...value }, replay)
  const prepare = () => emit({ queue: { paused: false, submittingId: 'input', preparing: true, inputStage: 'session', messages: [{ id: 'input', text: '继续', attachments: [] }] } })
  return { state, attention, emit, prepare, cancellations: () => cancellations }
}

for (const status of ['idle', 'error', 'interrupted'] as const) test(`activation snapshots cannot settle preparation from ${status}`, () => {
  const f = fixture(status)
  f.prepare()
  f.emit({ state: { goal: null, goalModeAvailable: true } })
  f.emit({ state: { tasks: [] }, taskSummary: { agentsRunning: false, settled: true } })
  assert.equal(f.state.notifications.length, 0)
  assert.equal(f.cancellations(), 0, '准备中的状态同步不能清掉交互')
  f.emit({ state: { status: 'running' } })
  f.emit({ state: { status: 'idle' }, finish: true })
  f.emit({ state: { status: 'idle' }, finish: true })
  assert.deepEqual(f.state.notifications.map(notice => notice.kind), ['success'])
})

test('preparation survives view eviction and idle summaries until real execution', () => {
  const f = fixture()
  f.prepare()
  delete f.state.views.s
  f.emit({ state: { status: 'idle' }, taskSummary: { agentsRunning: false, settled: false } })
  assert.equal(f.state.notifications.length, 0)
  f.emit({ state: { status: 'running' } })
  f.emit({ state: { status: 'idle' }, finish: true })
  assert.deepEqual(f.state.notifications.map(notice => notice.kind), ['success'])
})

test('preparation errors still notify once and interruption never announces success', () => {
  const f = fixture()
  f.prepare()
  f.emit({ state: { goal: null } })
  f.emit({ state: { status: 'error', lastError: 'engine unavailable' } })
  f.emit({ queue: { paused: true, messages: [] } })
  f.emit({ state: { status: 'error' } })
  assert.deepEqual(f.state.notifications.map(notice => [notice.kind, notice.message]), [['error', 'engine unavailable']])
  f.prepare()
  f.emit({ state: { status: 'interrupted' } })
  assert.equal(f.state.notifications.length, 0)
  assert.equal(f.state.attention.s?.kind, 'interrupted')
})

test('queue cancellation forgets preparation; queue consumption never forgets real execution', () => {
  const f = fixture()
  f.prepare()
  f.emit({ queue: { paused: true, messages: [] } })
  assert.equal(f.attention.active.has('s'), false)
  f.emit({ state: { status: 'idle' } })
  assert.equal(f.state.notifications.length, 0)
  f.prepare()
  f.emit({ state: { status: 'running' } })
  f.prepare()
  f.emit({ queue: { paused: false, messages: [] } })
  f.emit({ state: { status: 'idle' }, finish: true, taskSummary: { agentsRunning: true } })
  assert.equal(f.state.notifications.length, 0, '后台子代理仍在执行，继续等待')
  f.emit({ state: {}, taskSummary: { agentsRunning: false, settled: true } })
  assert.deepEqual(f.state.notifications.map(notice => notice.kind), ['success'])
})

test('replayed preparation cannot turn a later idle snapshot into completion', () => {
  const f = fixture()
  f.emit({ queue: { paused: false, submittingId: 'old', messages: [{ id: 'old', text: '旧消息', attachments: [] }] } }, true)
  f.emit({ state: { status: 'idle' } })
  assert.equal(f.state.notifications.length, 0)
  assert.equal(f.attention.active.size, 0)
})

test('busy rollback and unrelated task snapshots never report a rejected turn as complete', () => {
  const f = fixture()
  f.prepare()
  f.emit({ state: { status: 'running' } })
  f.emit({ state: { status: 'idle' }, finish: false })
  f.emit({ taskSummary: { agentsRunning: false, settled: true } })
  assert.equal(f.state.notifications.length, 0)
  f.emit({ state: { status: 'running' } })
  f.emit({ state: { status: 'idle' }, finish: true })
  assert.deepEqual(f.state.notifications.map(notice => notice.kind), ['success'])
})

test('duplicate queue snapshots cannot erase a preparation failure', () => {
  const f = fixture()
  f.prepare()
  f.emit({ state: { status: 'error', lastError: 'unavailable' } })
  f.emit({ eventSeq: 1, queue: { paused: false, submittingId: 'input', preparing: true, messages: [{ id: 'input', text: '继续', attachments: [] }] } })
  assert.equal(f.state.attention.s?.kind, 'error')
})

test('goal summaries suppress intermediate completion after the conversation view is evicted', () => {
  const f = fixture()
  const goal = { status: 'active' as const, is_current: true, state_version: 1 }
  f.emit({ state: { status: 'running' }, goalSummary: goal })
  delete f.state.views.s
  f.emit({ state: { status: 'idle' }, goalSummary: goal, finish: true })
  assert.equal(f.state.notifications.length, 0)
  f.emit({ goalSummary: { ...goal, status: 'complete', state_version: 2 } })
  assert.deepEqual(f.state.notifications.map(notice => notice.kind), ['success'])
  f.emit({ state: { status: 'idle' }, goalSummary: { ...goal, status: 'complete', state_version: 2 }, finish: true })
  assert.equal(f.state.notifications.length, 1)
})

test('pausing a goal without a loaded conversation never sends a success notification', () => {
  const f = fixture()
  delete f.state.views.s
  f.emit({ state: { status: 'running' }, goalSummary: { status: 'active', is_current: true, state_version: 1 } })
  f.emit({ state: { status: 'idle' }, finish: true, goalSummary: { status: 'paused', is_current: true, state_version: 2 } })
  assert.equal(f.state.notifications.length, 0)
  f.emit({ state: { status: 'running' } })
  f.emit({ state: { status: 'idle' }, finish: true })
  assert.deepEqual(f.state.notifications.map(notice => notice.kind), ['success'], '暂停目标后，普通对话仍需报完成')
})

for (const status of ['paused', 'blocked', 'usage_limited', 'budget_limited', null] as const) {
  test(`a ${status ?? 'cleared'} goal cannot be rearmed by running summaries before its turn ends`, () => {
    const f = fixture()
    delete f.state.views.s
    const goal = { status: 'active' as const, is_current: true, state_version: 1 }
    const stopped = status === null ? null : { ...goal, status, state_version: 2 }
    f.emit({ state: { status: 'running' }, goalSummary: goal })
    f.emit({ state: { status: 'running' }, goalSummary: stopped })
    f.emit({ state: { status: 'running' }, goalSummary: stopped, taskSummary: { agentsRunning: false } })
    f.emit({ state: { status: 'idle' }, goalSummary: stopped, finish: true })
    assert.equal(f.state.notifications.length, 0, '目标停止不等于目标完成')
    f.emit({ state: { status: 'running' }, goalSummary: stopped })
    f.emit({ state: { status: 'idle' }, goalSummary: stopped, finish: true })
    assert.deepEqual(f.state.notifications.map(notice => notice.kind), ['success'], '之后的普通对话仍需报完成')
  })
}

test('an old completion cannot stop or announce a newer execution', () => {
  const f = fixture()
  f.emit({ eventSeq: 20, state: { status: 'running', executionId: 'new' } })
  f.emit({ eventSeq: 19, state: { status: 'idle', executionId: null }, finish: true })
  assert.equal(f.state.views.s.status, 'running')
  assert.equal(f.state.views.s.executionId, 'new')
  assert.equal(f.state.notifications.length, 0)
  f.emit({ eventSeq: 21, state: { status: 'idle', executionId: null }, finish: true })
  assert.deepEqual(f.state.notifications.map(notice => notice.kind), ['success'])
})

test('clearing an active goal during the gap between turns is not success', () => {
  const f = fixture()
  f.emit({ state: { status: 'running' }, goalSummary: { status: 'active', is_current: true, state_version: 1 } })
  f.emit({ state: { status: 'idle' }, finish: true })
  f.emit({ goalSummary: null })
  assert.equal(f.state.notifications.length, 0)
})
