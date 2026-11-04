/**
 * [INPUT]: 依赖真实输入框、目标快照排序与共享组件夹具。
 * [OUTPUT]: 验证 /goal 模式、创建失败恢复、普通聊天隔离、暂停路由及旧快照拒绝。
 * [POS]: 目标交互回归；不启动模型或模拟前端续跑。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { latestGoal, type SessionGoal } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'
import { fixture, tick } from './helpers/composer.ts'

const snapshot = (values: Partial<SessionGoal> = {}): SessionGoal => ({
  goal_id: 'goal-one', generation: 1, state_version: 5, objective: '修复登录并通过测试',
  status: 'active', phase: 'working', is_current: true, active_seconds: 300, auto_turns: 2,
  effective_limits: { max_auto_turns: 20 }, usage: { charged_tokens: 1024 }, ...values,
})

test('/goal appears as a built-in command and arms Goal mode without submitting a message', async () => {
  const calls: unknown[][] = []
  const composer = fixture().mount('goal-mode', { goalControl: { available: true }, onSubmit: async (...args: unknown[]) => { calls.push(args) } })
  composer.focus()
  composer.text('/go')
  assert.equal(composer.suggestions().props.commands[0].name, 'goal')
  assert.equal(composer.suggestions().props.commands[0].builtin, true)
  composer.key()
  await tick()
  assert.equal(composer.input().props.value, '')
  assert.equal(composer.input().props.placeholder, 'goal.placeholder')
  assert.equal(calls.length, 0)
  assert.ok(composer.button('goal.exitMode'))
  composer.text('修复登录并通过测试')
  composer.key()
  await tick()
  assert.deepEqual(calls, [['修复登录并通过测试', [], { goal: true }]])
  assert.equal(composer.button('goal.exitMode'), undefined)
})

test('/goal with an objective creates a goal while regular conversation stays regular', async () => {
  const calls: unknown[][] = []
  const composer = fixture().mount('inline-goal', { goalControl: { available: true }, onSubmit: async (...args: unknown[]) => { calls.push(args) } })
  composer.text('/goal 修复登录并通过测试')
  composer.key()
  await tick()
  assert.deepEqual(calls[0], ['修复登录并通过测试', [], { goal: true }])
  composer.props.goalControl.goal = snapshot()
  composer.text('先解释一下你准备怎么做')
  composer.key()
  await tick()
  assert.deepEqual(calls[1], ['先解释一下你准备怎么做', []], 'normal chat must not become goal work')
})

test('failed goal creation retains the objective and the Goal marker', async () => {
  const composer = fixture().mount('failed-goal', { goalControl: { available: true }, onSubmit: async () => { throw new Error('offline') } })
  composer.text('/goal')
  composer.key()
  await tick()
  composer.text('修复登录')
  composer.key()
  await tick()
  assert.equal(composer.input().props.value, '修复登录')
  assert.ok(composer.button('goal.exitMode'))
  assert.equal(composer.error(), 'offline')
  composer.key({ key: 'Escape' })
  assert.equal(composer.button('goal.exitMode'), undefined)
  assert.equal(composer.input().props.value, '修复登录')
})

test('unavailable and duplicate goals never fall through to the model', async () => {
  let sent = 0
  for (const goalControl of [{ available: false }, { available: true, goal: snapshot() }]) {
    const composer = fixture().mount('refused-goal', { goalControl, onSubmit: async () => { sent++ } })
    composer.text('/goal 修复登录')
    composer.key()
    await tick()
    assert.equal(sent, 0)
    assert.equal(composer.input().props.value, '/goal 修复登录')
    assert.equal(composer.error(), goalControl.available ? 'goal.existing' : 'goal.unavailable')
  }
})

test('goal pause uses the goal controller and Escape does not cancel an unrelated user turn', async () => {
  const actions: string[] = []
  let cancelled = 0
  const composer = fixture().mount('pause-goal', { running: true, goalControl: { available: true, executing: true, goal: snapshot(), onAction: async (action: string) => { actions.push(action) } }, onCancel: async () => { cancelled++ } })
  composer.key({ key: 'Escape' })
  await tick()
  assert.deepEqual(actions, ['pause'])
  assert.equal(cancelled, 0)
  composer.props.goalControl.executing = false
  composer.key({ key: 'Escape' })
  await tick()
  assert.equal(cancelled, 1)
  composer.text('/goal pause')
  composer.key()
  await tick()
  assert.deepEqual(actions, ['pause', 'pause'])
})

test('automatic turns do not announce completion and paused goals still allow normal chat notifications', () => {
  const loader = createSourceLoader({})
  const { createAttention } = loader.load(loader.source('features/sessions/attention.ts'))
  const { createStateEvents } = loader.load(loader.source('features/sessions/state-events.ts'))
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const state: any = { views: { s: emptyView('s', '/workspace') }, attention: {}, notifications: [], notificationScope: null }
  let id = 0
  const attention = createAttention({ get: () => state, set: (update: any) => Object.assign(state, update(state)), nextId: () => String(++id), cancelInteractions() {} })
  const apply = createStateEvents({
    view: () => state.views.s, summary: () => undefined, add() {}, patchSummary() {}, buffer() {}, queue() {}, refresh() {},
    patchView: (_: string, update: any) => { state.views.s = update(state.views.s) }, attention,
  })
  let seq = 0
  const emit = (patch: any, finish = false) => apply({ sessionId: 's', state: patch, eventSeq: ++seq, finish })
  emit({ goal: snapshot(), status: 'running' })
  emit({ status: 'idle' }, true)
  assert.equal(state.notifications.length, 0, 'turn completion is not goal completion')
  emit({ goal: snapshot({ status: 'complete', state_version: 6 }) })
  assert.equal(state.notifications.length, 1)
  assert.equal(state.notifications[0].kind, 'success')
  emit({ status: 'idle' }, true)
  assert.equal(state.notifications.length, 1, 'final turn must not duplicate goal completion')
  emit({ goal: snapshot({ goal_id: 'second', state_version: 10 }), status: 'running' })
  emit({ status: 'idle' }, true)
  emit({ goal: snapshot({ goal_id: 'second', status: 'paused', state_version: 11 }) })
  assert.equal(state.notifications.length, 0, 'pausing must not announce success')
  emit({ status: 'running' })
  emit({ status: 'idle' }, true)
  assert.equal(state.notifications.length, 1, 'ordinary chat continues to notify while the goal is paused')
})

test('persistent state versions reject delayed snapshots even across different goals', () => {
  const current = snapshot({ goal_id: 'new-goal', state_version: 12 })
  assert.equal(latestGoal(current, snapshot({ state_version: 11 })), current)
  const cleared = snapshot({ goal_id: current.goal_id, state_version: 13, is_current: false })
  assert.equal(latestGoal(current, cleared), cleared)
  assert.equal(latestGoal(cleared, snapshot({ state_version: 5 })), cleared)
  assert.equal(latestGoal(current, null), null)
})
