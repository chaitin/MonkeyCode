/**
 * [INPUT]: 依赖真实输入框、目标快照排序与共享组件夹具。
 * [OUTPUT]: 验证按语言资源渲染的输入框目标模式标签、常驻 Goal 入口、设置阶段无浮条、目标确认后浮条与输入框独立组合、/goal 模式、创建失败恢复、普通聊天隔离、暂停路由及旧快照拒绝；编辑态隐藏重复正文与详情信息，取消恢复原展开状态；所有状态的单行摘要同时保留耗时和紧凑用量且不展示续跑次数，部分用量不冒充确定总量；所有目标头部摘要保持单行，完整正文在下方展开区显示，无验收结果或仅有验收要求时不渲染空报告，有结果后单层展开；受阻或等待说明默认收起，摘要和箭头都可切换，快照与编辑保留展开选择，继续入口始终可用；首页与会话的普通、设计、视频及展开输入框中，Goal 入口、设置中和已启动标记均不分隔专家与设计控件；耗时秒级刷新、分钟边界、快照校准、暂停及完成停止计时。
 * [POS]: 目标交互回归；不启动模型或模拟前端续跑。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { latestGoal, type SessionGoal } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'
import { elements, fixture, tick } from './helpers/composer.ts'
import zhCN from '../src/shared/i18n/locales/zh-CN.ts'
import enUS from '../src/shared/i18n/locales/en-US.ts'

const snapshot = (values: Partial<SessionGoal> = {}): SessionGoal => ({
  goal_id: 'goal-one', generation: 1, state_version: 5, objective: '修复登录并通过测试',
  status: 'active', phase: 'working', is_current: true, active_seconds: 300, auto_turns: 2,
  effective_limits: { max_auto_turns: 20 }, usage: { charged_tokens: 1024 }, ...values,
})

test('首页和会话选择 Goal 时只切换输入状态，目标未确认前不显示浮条', () => {
  for (const newSession of [true, false]) {
    const composer = fixture().mount('visible-goal-' + newSession, { newSession, goalControl: { available: true } })
    assert.equal(composer.button('goal.start').props.disabled, false)
    composer.button('goal.start').props.onClick()
    assert.equal(composer.input().props.placeholder, 'goal.placeholder')
    assert.equal(composer.find('section').length, 0)
    assert.equal(composer.find('GoalPanel').length, 0)
    composer.text('完成登录流程重构')
    assert.equal(composer.find('section').length, 0)
    composer.button('goal.exitMode').props.onClick()
    assert.equal(composer.input().props.value, '完成登录流程重构')
  }
})

test('所有对话输入框及展开状态的 Goal 都排在完整设计控件组之后', () => {
  for (const newSession of [true, false]) {
    for (const appearance of ['default', 'canvas', 'video']) {
      for (const goal of [undefined, snapshot()]) {
        const control = (name: string) => React.createElement('button', { key: name, 'data-design-control': name }, name)
        const composer = fixture().mount('design-goal-order-' + newSession + '-' + appearance + '-' + Boolean(goal), {
          newSession,
          appearance,
          expertControl: control('expert'),
          designControls: React.createElement(React.Fragment, null, control('style'), control('system')),
          goalControl: { available: true, goal },
        })
        const checkOrder = () => {
          const toolbar = composer.find('div').find(node => node.props.className === 'composer-tools')
          const order = elements(toolbar).flatMap(node => node.props['data-design-control']
            ? [node.props['data-design-control']]
            : node.props.className === 'composer-goal-chip' ? ['goal'] : [])
          assert.deepEqual(order, ['expert', 'style', 'system', 'goal'], newSession + ':' + appearance + ':' + Boolean(goal))
          const chip = elements(toolbar).find(node => node.props.className === 'composer-goal-chip')!
          assert.ok(elements(chip).some(node => node.type === 'span' && node.props.children === 'goal.mode'), '所有输入框和目标状态均通过语言资源显示模式标签')
        }
        checkOrder()
        if (!goal) {
          composer.button('goal.start').props.onClick()
          checkOrder()
        }
        composer.button('composer.expandInput').props.onClick()
        checkOrder()
      }
    }
  }
})

test('未协商能力时保留可见但禁用的 Goal 入口，不展示虚假状态', () => {
  const composer = fixture().mount('disabled-goal-entry', { newSession: true, goalControl: { available: false } })
  assert.equal(composer.button('goal.start').props.disabled, true)
  assert.equal(composer.button('goal.start').props.title, 'goal.unavailable')
  assert.equal(composer.find('section').length, 0)
})

test('只有确认后的目标才显示窄背板，展开后随编辑器一起保留', () => {
  const composer = fixture().mount('attached-goal', { goalControl: { available: true, goal: snapshot({ status: 'paused' }), onAction: async () => {} } })
  for (const expanded of [false, true]) {
    if (expanded) composer.button('composer.expandInput').props.onClick()
    const stack = composer.find('div').find(node => node.props.className === 'composer-stack')
    const children = elements(stack)
    const frame = children.find(node => node.props.className === 'composer-frame')
    const bar = children.find(node => node.type === 'GoalPanel')
    assert.ok(bar)
    assert.equal(elements(frame).some(node => node.type === 'GoalPanel'), false, '浮条不属于输入框边框')
    assert.ok(children.indexOf(bar) < children.indexOf(frame))
  }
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

test('真实目标栏摘要与下方正文分层，编辑恢复原状态，用量口径与验收折叠正确', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@monkeyai/ui/components/button': { Button: ({ variant: _variant, size: _size, ...props }: any) => React.createElement('button', props) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/shared/notify-error': { notifyError: () => {} },
  })
  const { GoalPanel } = loader.load(loader.source('features/sessions/GoalPanel.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const goal = snapshot({ objective: '制作百智办公品牌横幅，包含品牌 Logo 与角色图', acceptance_requirements: ['测试通过'] })
  await React.act(async () => root.render(React.createElement(GoalPanel, { goal, onAction: async () => {} })))
  const count = () => container.textContent!.split(goal.objective).length - 1
  assert.equal(count(), 1)
  assert.equal(container.querySelector('.composer-goal-summary')!.getAttribute('aria-expanded'), 'false')
  assert.ok(container.querySelector('button[aria-label="goal.details"]'), '没有验收结果也能展开完整目标正文')
  assert.equal(container.querySelector('.composer-goal-details'), null)
  assert.equal(container.querySelector('.composer-goal-elapsed')!.textContent, '5m')
  assert.equal(container.querySelector('.composer-goal-tokens')!.textContent?.trim(), 'goal.tokensCompact')
  await React.act(async () => container.querySelector<HTMLElement>('.composer-goal-summary')!.click())
  assert.equal(container.querySelector('.composer-goal-summary')!.getAttribute('aria-expanded'), 'true')
  assert.equal(container.querySelector('.composer-goal-objective-full')!.textContent, goal.objective, '完整目标在下方详情显示')
  assert.equal(container.querySelector('.composer-goal-report'), null, '没有验收结果不渲染空报告')
  await React.act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="goal.collapse"]')!.click())
  assert.equal(container.querySelector('.composer-goal-summary')!.getAttribute('aria-expanded'), 'false')
  await React.act(async () => root.render(React.createElement(GoalPanel, { goal: { ...goal, requirements_evidence: [{ requirement: '测试通过', result: 'satisfied' }] }, onAction: async () => {} })))
  assert.equal(container.querySelector('.composer-goal-details'), null, '收到验收结果也不自动展开')
  await React.act(async () => container.querySelector<HTMLButtonElement>('.composer-goal-summary')!.click())
  assert.equal(container.querySelector('.composer-goal-summary')!.getAttribute('aria-expanded'), 'true')
  assert.equal(container.querySelector('.composer-goal-objective')!.textContent, goal.objective)
  assert.equal(count(), 2, '摘要与下方全文各一份，报告不重复正文')
  assert.equal(container.querySelectorAll('.composer-goal-objective-full').length, 1)
  assert.ok(container.querySelector('.composer-goal-details')!.contains(container.querySelector('.composer-goal-objective-full')))
  assert.ok(!container.querySelector('.composer-goal-row')!.contains(container.querySelector('.composer-goal-objective-full')))
  await React.act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="goal.edit"]')!.click())
  assert.equal(container.querySelector('.composer-goal-objective'), null)
  const editor = container.querySelector<HTMLTextAreaElement>('textarea[data-slot="textarea"]')!
  assert.ok(editor, '复用共享输入组件，避免浏览器原生外框与自定义外框叠加')
  assert.equal(editor.value, goal.objective)
  assert.equal(container.querySelector('.composer-goal-usage'), null)
  assert.equal(container.querySelector<HTMLButtonElement>('.composer-goal-summary')!.disabled, true)
  assert.equal(container.querySelector<HTMLButtonElement>('button[aria-label="goal.collapse"]')!.disabled, true)
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'common.cancel')!.click())
  assert.equal(container.querySelector('textarea'), null)
  assert.equal(count(), 2)
  assert.equal(container.querySelector('.composer-goal-objective')!.textContent, goal.objective)
  assert.ok(container.querySelector('.composer-goal-details'), '原本展开的详情在取消后仍展开')
  for (const [uncertain, tokens, key] of [[false, 0, 'goal.tokens'], [false, 219977, 'goal.tokens'], [true, 219977, 'goal.tokensPartial'], [true, 0, 'goal.tokensUnknown']] as const) {
    const value = { ...goal, status: 'complete', auto_turns: 0, usage_uncertain: uncertain, usage: { charged_tokens: tokens }, acceptance_requirements: ['测试通过'], requirements_evidence: [{ requirement: '测试通过', result: 'satisfied', evidence_refs: ['out/banner.png'] }], final_response: '输出已保存' }
    await React.act(async () => root.render(React.createElement(GoalPanel, { goal: value, onAction: async () => {} })))
    assert.equal(container.querySelector('.composer-goal-tokens')!.getAttribute('title'), 'goal.tokenUsage: ' + key)
    assert.equal(container.querySelector('.composer-goal-elapsed')!.getAttribute('title'), 'goal.elapsed')
    assert.equal(container.textContent!.includes('goal.turns'), false)
    const report = container.querySelector('.composer-goal-report')!
    assert.equal(container.querySelector('details'), null, '验收记录不能再嵌套一层折叠')
    assert.ok(report.contains(container.querySelector('.composer-goal-evidence')))
    assert.equal(container.querySelectorAll('.composer-goal-reason').length, 0, '完成状态不再重复堆放未确认提示')
  }
  await React.act(async () => container.querySelector<HTMLButtonElement>('.composer-goal-summary')!.click())
  assert.equal(container.querySelector('.composer-goal-details'), null)
  await React.act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="goal.edit"]')!.click())
  assert.ok(container.querySelector('.composer-goal-editor'))
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'common.cancel')!.click())
  assert.equal(container.querySelector('.composer-goal-details'), null, '编辑不能把原本收起的详情自动展开')

  await React.act(async () => root.render(React.createElement(GoalPanel, { goal: { ...goal, final_response: '输出已保存' }, onAction: async () => {} })))
  assert.ok(container.querySelector('button[aria-label="goal.details"]'), '只有输出结果时也能展开')
  await React.act(async () => container.querySelector<HTMLButtonElement>('.composer-goal-summary')!.click())
  assert.equal(container.querySelector('.composer-goal-report .composer-goal-full')!.textContent, '输出已保存')
  const blocked = { ...goal, status: 'blocked', usage_uncertain: true, reason_code: 'usage_unknown', reason: 'Provider usage could not be determined.' }
  await React.act(async () => root.render(React.createElement(GoalPanel, { goal: blocked, onAction: async () => {} })))
  assert.equal(container.querySelector('.composer-goal-report'), null, '验收结果消失后不保留空报告')
  assert.equal(container.querySelector('.composer-goal-objective-full')!.textContent, goal.objective, '展开的目标正文不依赖验收结果')
  assert.equal(container.querySelector('.composer-goal-state')!.getAttribute('title'), 'goal.stopReasons.usage_unknown', '收起后仍可查看继续目标前必须核对用量的警告')
  assert.ok(container.querySelector('.composer-goal-state')!.getAttribute('aria-label')!.includes('goal.stopReasons.usage_unknown'))
})

test('目标不足一分钟显示秒数并实时刷新，快照校准且暂停和完成后停止计时', async t => {
  const dom = createMarkdownDom()
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 50_000 })
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@monkeyai/ui/components/button': { Button: ({ variant: _variant, size: _size, ...props }: any) => React.createElement('button', props) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/shared/notify-error': { notifyError: () => {} },
  })
  const { GoalPanel, goalDuration } = loader.load(loader.source('features/sessions/GoalPanel.tsx'))
  for (const [seconds, expected] of [[-1, '0s'], [0, '0s'], [0.9, '0s'], [1, '1s'], [59, '59s'], [59.9, '59s'], [60, '1m'], [119, '1m'], [120, '2m'], [3599, '59m'], [3600, '1h 0m'], [3660, '1h 1m']] as const) {
    assert.equal(goalDuration(seconds), expected)
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = async (goal: SessionGoal) => {
    await React.act(async () => root.render(React.createElement(GoalPanel, { goal, onAction: async () => {} })))
  }
  const elapsed = () => container.querySelector('.composer-goal-elapsed')?.textContent
  const advance = async (milliseconds: number) => { await React.act(async () => t.mock.timers.tick(milliseconds)) }

  await render(snapshot({ active_seconds: 0 }))
  assert.equal(container.querySelector('.composer-goal-details'), null, '耗时无需展开即可实时刷新')
  assert.equal(elapsed(), '0s')
  await advance(1000)
  assert.equal(elapsed(), '1s')
  await advance(1000)
  assert.equal(elapsed(), '2s')
  await render(snapshot({ active_seconds: 0, state_version: 6 }))
  await advance(1000)
  assert.equal(elapsed(), '3s', '同秒快照不能把展示时钟反复归零')
  await render(snapshot({ active_seconds: 58, state_version: 7 }))
  assert.equal(elapsed(), '58s', '新累计时长校准本地展示')
  await advance(1000)
  assert.equal(elapsed(), '59s')
  await advance(1000)
  assert.equal(elapsed(), '1m')
  await advance(60_000)
  assert.equal(elapsed(), '2m')

  await render(snapshot({ active_seconds: 12, status: 'paused', current_execution_id: 'stopping' }))
  await advance(5000)
  assert.equal(elapsed(), '12s', '暂停后的收尾执行不继续累计目标时长')
  await render(snapshot({ active_seconds: 12, wait: { kind: 'task', reason: '等待后台任务' } }))
  await advance(1000)
  assert.equal(elapsed(), '13s', '活动目标等待任务时与引擎一样继续计时')
  await render(snapshot({ active_seconds: 14, status: 'complete' }))
  await advance(5000)
  assert.equal(elapsed(), '14s', '完成后保留引擎记录的秒数')
  await render(snapshot({ goal_id: 'goal-two', active_seconds: 0 }))
  assert.equal(elapsed(), '0s', '切换目标不能沿用前一个目标的时钟')
  await advance(1000)
  assert.equal(elapsed(), '1s')
  await render(snapshot({ is_current: false, active_seconds: 1 }))
  await advance(5000)
  assert.equal(elapsed(), undefined)
})

test('所有目标状态的单行摘要同时显示耗时与用量，完成后不显示预算分母', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: (key: string, values: any) => key === 'goal.tokenBudget'
      ? values.used + ' / ' + values.budget
      : key === 'goal.tokensCompact' ? values.value + ' Token' : key }) },
    '@monkeyai/ui/components/button': { Button: ({ variant: _variant, size: _size, ...props }: any) => React.createElement('button', props) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/shared/notify-error': { notifyError: () => {} },
  })
  const { GoalPanel } = loader.load(loader.source('features/sessions/GoalPanel.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = async (values: Partial<SessionGoal>) => {
    await React.act(async () => root.render(React.createElement(GoalPanel, { goal: snapshot(values), onAction: async () => {} })))
  }
  const summary = () => container.querySelector('.composer-goal-tokens')?.textContent?.trim()
  const limits = { token_budget: 50_000, max_auto_turns: 100 }
  await render({ effective_limits: limits, usage: { charged_tokens: 12_500 } })
  assert.equal(summary(), '12.5K / 50K', container.innerHTML)
  assert.equal(container.querySelector('.composer-goal-details'), null)
  assert.equal(container.querySelector('.composer-goal-elapsed')!.textContent, '5m')
  assert.equal(container.querySelector('.composer-goal-tokens')!.getAttribute('title'), 'goal.tokenUsage: goal.tokens / 50000')
  assert.equal(container.textContent!.includes('goal.turns'), false)
  assert.equal(container.textContent!.includes('100'), false, '运行时续跑上限不在界面充当进度')
  await render({ effective_limits: limits, usage: { charged_tokens: 0 } })
  assert.equal(summary(), '0 / 50K')
  await render({ status: 'complete', effective_limits: limits, usage: { charged_tokens: 40_000 } })
  assert.equal(summary(), '40K Token')
  await render({ status: 'budget_limited', effective_limits: limits, usage: { charged_tokens: 63_876 } })
  assert.equal(summary(), '63.9K / 50K')
  for (const status of ['active', 'complete', 'budget_limited'] as const) {
    await render({ status, effective_limits: limits, usage: { charged_tokens: 12_500 }, usage_uncertain: true })
    assert.equal(summary(), 'goal.tokensUnknown', '用量缺失时不能展示虚假的完整预算比例')
    assert.equal(container.querySelector('.composer-goal-tokens')!.getAttribute('title'), 'goal.tokenUsage: goal.tokensPartial')
  }
  for (const status of ['paused', 'blocked', 'usage_limited'] as const) {
    await render({ status, effective_limits: limits })
    assert.equal(summary(), '1K / 50K', '暂停及受阻时也保留用量')
    assert.equal(container.querySelector('.composer-goal-elapsed')!.textContent, '5m', '停止状态无需展开即可查看累计用时')
    assert.equal(container.querySelector('.composer-goal-details'), null)
  }
  await render({ active_seconds: 120 })
  assert.equal(summary(), '1K Token')
  assert.equal(container.querySelector('.composer-goal-elapsed')!.textContent, '2m')
  await render({ status: 'complete', active_seconds: 120 })
  assert.equal(summary(), '1K Token')
  assert.equal(container.querySelector('.composer-goal-elapsed')!.textContent, '2m')
  await render({ status: 'budget_limited' })
  assert.equal(summary(), '1K Token', '没有 Token 预算时不把其他运行上限显示为 Token 预算')
  assert.equal(container.querySelector('.composer-goal-elapsed')!.textContent, '5m')
})

test('停止原因和下一步无需验收记录也可展开收起，区分内部停止、用户阻塞与自动等待', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let resource: any = zhCN
  const translate = (key: string) => key.split('.').reduce((value, part) => value?.[part], resource) ?? key
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ t: translate }) },
    '@monkeyai/ui/components/button': { Button: ({ variant: _variant, size: _size, ...props }: any) => React.createElement('button', props) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/shared/notify-error': { notifyError: () => {} },
  })
  const { GoalPanel } = loader.load(loader.source('features/sessions/GoalPanel.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const actions: string[] = []
  const render = async (values: Partial<SessionGoal>, disabled = false) => {
    await React.act(async () => root.render(React.createElement(GoalPanel, { goal: snapshot(values), disabled, onAction: async (action: string) => { actions.push(action) } })))
  }
  const blocked: Partial<SessionGoal> = { status: 'blocked', reason_code: 'usage_unknown', usage_uncertain: true }
  await render(blocked)
  assert.equal(container.querySelector('.composer-goal-state')!.textContent, '目标受阻')
  assert.equal(container.querySelector('.composer-goal-notice'), null, '停止说明默认收起')
  assert.equal(container.querySelector('.composer-goal-summary')!.getAttribute('aria-expanded'), 'false')
  assert.ok(container.querySelector('.composer-goal-resume'), '收起时继续入口仍可用')
  await React.act(async () => container.querySelector<HTMLButtonElement>('.composer-goal-resume')!.click())
  assert.equal(container.querySelector('.composer-goal-summary')!.getAttribute('aria-expanded'), 'false', '继续操作不误触展开')
  assert.equal(container.querySelector('.composer-goal-notice'), null)
  actions.length = 0
  await React.act(async () => container.querySelector<HTMLButtonElement>('.composer-goal-summary')!.click())
  assert.equal(container.querySelector('.composer-goal-summary')!.getAttribute('aria-expanded'), 'true')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="收起目标详情"]')!.click())
  assert.equal(container.querySelector('.composer-goal-notice'), null, '箭头也能收起停止说明')
  await render({ ...blocked, state_version: 6 })
  assert.equal(container.querySelector('.composer-goal-notice'), null, '新快照不重置用户的收起选择')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="编辑目标"]')!.click())
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '取消')!.click())
  assert.equal(container.querySelector('.composer-goal-notice'), null, '取消编辑后恢复收起状态')
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="展开目标详情"]')!.click())
  assert.ok(container.querySelector('.composer-goal-notice')!.textContent!.includes(zhCN.goal.stopReasons.usage_unknown))
  assert.ok(container.querySelector('.composer-goal-next-step')!.textContent!.includes(zhCN.goal.nextSteps.inspect))
  assert.equal(container.querySelector('.composer-goal-objective-full')!.textContent, snapshot().objective)
  assert.equal(container.querySelector('.composer-goal-report'), null)
  assert.ok(container.querySelector('[aria-label="收起目标详情"]'))
  const resume = () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === translate('goal.resume'))!
  assert.ok(resume(), '恢复入口必须有可见文字，不能只靠播放图标')
  await React.act(async () => resume().click())
  assert.deepEqual(actions, ['resume'])
  assert.ok(container.querySelector('.composer-goal-notice'), '继续操作不误触收起')
  await render(blocked, true)
  assert.equal(resume().disabled, true)
  await React.act(async () => resume().click())
  assert.deepEqual(actions, ['resume'], '断线或禁用时不可继续')

  await render(blocked)
  await React.act(async () => container.querySelector<HTMLButtonElement>('[aria-label="编辑目标"]')!.click())
  assert.equal(container.querySelector('.composer-goal-notice'), null)
  await React.act(async () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '取消')!.click())
  assert.ok(container.querySelector('.composer-goal-notice'))

  for (const code of ['runtime_error', 'empty_response', 'execution_failure', 'permission_denied', 'unsupported_capability']) {
    await render({ status: 'blocked', reason_code: code })
    assert.ok(container.querySelector('.composer-goal-reason')!.textContent!.includes(translate('goal.stopReasons.' + code)))
    assert.ok(container.querySelector('.composer-goal-next-step'))
  }
  await render({ status: 'blocked', reason: '缺少测试账号。请提供只读测试账号。' })
  assert.ok(container.querySelector('.composer-goal-reason')!.textContent!.includes('请提供只读测试账号。'))
  await render({ status: 'blocked', reason: '缺少测试数据，请提供测试环境。'.repeat(100) })
  assert.equal(container.querySelector<HTMLElement>('.composer-goal-reason')!.tabIndex, 0, '长原因支持键盘滚动，不挤走下一步和输入框')
  await render({ status: 'blocked' })
  assert.ok(container.querySelector('.composer-goal-reason')!.textContent!.includes('没有提供具体原因'))

  for (const code of ['token_budget', 'auto_turn_budget', 'active_time_budget']) {
    await render({ status: 'budget_limited', reason_code: code })
    assert.ok(container.querySelector('.composer-goal-reason')!.textContent!.includes(translate('goal.stopReasons.' + code)))
    assert.equal(resume(), undefined, '运行上限不能展示无效的继续按钮')
  }
  await render({ wait: { kind: 'background', reason: '等待测试任务完成' } })
  assert.ok(container.querySelector('.composer-goal-reason')!.textContent!.includes('等待测试任务完成'))
  assert.ok(container.querySelector('.composer-goal-next-step')!.textContent!.includes('无需你手动继续'))
  assert.equal(resume(), undefined)
  await render({ status: 'paused', reason_code: 'resume_confirmation' })
  assert.ok(container.querySelector('.composer-goal-reason')!.textContent!.includes('应用重启'))
  assert.ok(resume())
  await render({ status: 'usage_limited', reason_code: 'provider_usage_limit' })
  assert.ok(container.querySelector('.composer-goal-next-step')!.textContent!.includes('额度或频率限制'))

  resource = enUS
  await render(blocked)
  assert.equal(container.querySelector('.composer-goal-state')!.textContent, 'Goal blocked')
  assert.ok(container.querySelector('.composer-goal-notice')!.textContent!.includes(enUS.goal.stopReasons.usage_unknown))
  assert.ok(resume())
  for (const status of ['active', 'complete'] as const) {
    await render({ status })
    assert.equal(container.querySelector('.composer-goal-notice'), null, '恢复或完成后不残留停止说明')
  }
})

test('persistent state versions reject delayed snapshots even across different goals', () => {
  const current = snapshot({ goal_id: 'new-goal', state_version: 12 })
  assert.equal(latestGoal(current, snapshot({ state_version: 11 })), current)
  const cleared = snapshot({ goal_id: current.goal_id, state_version: 13, is_current: false })
  assert.equal(latestGoal(current, cleared), cleared)
  assert.equal(latestGoal(cleared, snapshot({ state_version: 5 })), cleared)
  assert.equal(latestGoal(current, null), null)
})
