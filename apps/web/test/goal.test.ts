/**
 * [INPUT]: 依赖真实输入框、目标快照排序与共享组件夹具。
 * [OUTPUT]: 验证目标创建、快照与控制路由、输入框及目标摘要的交互，覆盖计时校准、十语预算与部分计量。
 * [POS]: 目标交互回归；不启动模型或模拟前端续跑。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { latestGoal, type SessionGoal } from '@monkeyai/protocol'
import { DESKTOP_LOCALES } from '@monkeyai/host-bridge'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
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
    const entry = composer.find('ComposerMenu')[0].props.goalControl
    assert.equal(entry.disabled, false)
    assert.equal(composer.button('goal.start'), undefined, '一级工具栏不再放目标入口')
    entry.onSelect()
    assert.equal(composer.input().props.placeholder, 'goal.placeholder')
    assert.equal(composer.find('section').length, 0)
    assert.equal(composer.find('GoalPanel').length, 0)
    composer.text('完成登录流程重构')
    assert.equal(composer.find('section').length, 0)
    composer.button('goal.exitMode').props.onClick()
    assert.equal(composer.input().props.value, '完成登录流程重构')
  }
})

test('所有输入框的目标设置标识位于正文开头，不改设计控件及已启动标记的位置', () => {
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
          assert.deepEqual(order, ['expert', 'style', 'system', ...(goal ? ['goal'] : [])], newSession + ':' + appearance + ':' + Boolean(goal))
          const chip = elements(toolbar).find(node => node.props.className === 'composer-goal-chip')
          if (goal) assert.ok(elements(chip).some(node => node.type === 'span' && node.props.children === 'goal.mode'), '已启动模式标签保持不变')
          const prefix = composer.button('goal.exitMode')
          if (prefix) {
            const row = composer.find('div').find(node => node.props.className === 'composer-input-row')
            const children = elements(row)
            assert.ok(children.indexOf(prefix) < children.findIndex(node => node.type === 'textarea'), '标识和正文位于同一输入行')
            assert.ok(elements(prefix).some(node => node.type === 'span' && node.props.children === 'goal.label'))
            assert.equal(elements(toolbar).includes(prefix), false, '选中态不占底栏入口')
          }
        }
        checkOrder()
        if (!goal) {
          composer.find('ComposerMenu')[0].props.goalControl.onSelect()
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
  assert.equal(composer.find('ComposerMenu')[0].props.goalControl.disabled, true)
  assert.equal(composer.button('goal.start'), undefined)
  assert.equal(composer.button('goal.exitMode'), undefined)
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

test('目标卡片保持单行，不展开全文或验收要求，编辑后恢复摘要', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ i18n: { language: 'en-US' }, t: (key: string) => key }) },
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
  const goal = snapshot({ objective: '制作百智办公品牌横幅，包含品牌 Logo 与角色图', acceptance_requirements: ['测试通过'], requirements_evidence: [{ requirement: '测试通过', result: 'satisfied', evidence_refs: ['fixture:test'] }], final_response: '输出已保存' })
  await React.act(async () => root.render(React.createElement(GoalPanel, { goal, onAction: async () => {} })))
  assert.equal(container.textContent!.includes(goal.objective), false)
  assert.equal(container.querySelector('button[aria-label="goal.details"]'), null, '点击卡片不展开全文')
  assert.equal(container.querySelector('.composer-goal-details'), null)
  assert.equal(container.querySelector('.composer-goal-objective'), null, '常驻条不显示目标正文')
  assert.equal(container.querySelector('.composer-goal')!.getAttribute('title'), goal.objective)
  await React.act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="goal.edit"]')!.click())
  assert.equal(container.querySelector('textarea')!.value, goal.objective)
  await React.act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === 'common.cancel')!.click())
  assert.equal(container.querySelector('textarea'), null)
  assert.equal(container.querySelector('.composer-goal')!.getAttribute('title'), goal.objective)
  assert.equal(container.querySelector('.composer-goal-details'), null)
})

test('目标不足一分钟显示秒数并实时刷新，快照校准且暂停和完成后停止计时', async t => {
  const dom = createMarkdownDom()
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 50_000 })
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ i18n: { language: 'en-US' }, t: (key: string) => key }) },
    '@monkeyai/ui/components/button': { Button: ({ variant: _variant, size: _size, ...props }: any) => React.createElement('button', props) },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/shared/notify-error': { notifyError: () => {} },
  })
  const { GoalPanel, goalDuration } = loader.load(loader.source('features/sessions/GoalPanel.tsx'))
  for (const [seconds, expected] of [[-1, '0s'], [0, '0s'], [0.9, '0s'], [1, '1s'], [59, '59s'], [59.9, '59s'], [60, '1m'], [119, '1m'], [120, '2m'], [3599, '59m'], [3600, '1h 0m'], [3660, '1h 1m']] as const) {
    assert.equal(goalDuration(seconds, 'en-US'), expected)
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
  assert.equal(elapsed(), undefined, '暂停时不显示用时')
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

test('目标摘要按状态显示耗时或用量，完成后保留预算', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const locales = DESKTOP_LOCALES.map(({ value }) => value)
  const i18n = await initTestI18n(...locales)
  await i18n.changeLanguage('en-US')
  const loader = createSourceLoader({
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
  assert.equal(container.querySelector('.composer-goal-elapsed'), null, '有预算时不同时显示用时')
  assert.equal(container.querySelector('.composer-goal-tokens')!.getAttribute('title'), 'Goal token usage: 12,500 goal-metered tokens / 50,000')
  assert.equal(container.textContent!.includes('goal.turns'), false)
  assert.equal(container.textContent!.includes('100'), false, '运行时续跑上限不在界面充当进度')
  await render({ effective_limits: limits, usage: { charged_tokens: 0 } })
  assert.equal(summary(), '0 / 50K')
  await render({ status: 'complete', effective_limits: limits, usage: { charged_tokens: 40_000 } })
  assert.equal(summary(), '40K / 50K')
  await render({ status: 'budget_limited', effective_limits: limits, usage: { charged_tokens: 63_876 } })
  assert.equal(summary(), '63.9K / 50K')
  for (const status of ['active', 'complete', 'budget_limited'] as const) {
    await render({ status, effective_limits: limits, usage: { charged_tokens: 12_500 }, usage_uncertain: true })
    assert.equal(summary(), '12.5K / 50K', '用量不完整时也显示已记录用量和总额度')
    assert.equal(container.querySelector('.composer-goal-tokens')!.getAttribute('title'), 'Goal token usage: 12,500 tokens recorded · usage incomplete / 50,000')
  }
  for (const locale of locales) {
    await React.act(async () => { await i18n.changeLanguage(locale) })
    const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 })
    assert.equal(summary(), i18n.t('goal.tokenBudget', { used: compact.format(12500), budget: compact.format(50000) }))
    const title = container.querySelector('.composer-goal-tokens')!.getAttribute('title')!
    assert.ok(title.includes((12500).toLocaleString(locale)), title)
    assert.ok(title.includes((50000).toLocaleString(locale)), title)
  }
  await React.act(async () => { await i18n.changeLanguage('en-US') })
  for (const status of ['paused', 'blocked', 'usage_limited'] as const) {
    await render({ status, effective_limits: limits })
    assert.equal(container.querySelector('.composer-goal-tokens'), null, '暂停及受阻时不显示用量')
    assert.equal(container.querySelector('.composer-goal-elapsed'), null)
  }
  await render({ active_seconds: 120 })
  assert.equal(container.querySelector('.composer-goal-tokens'), null)
  assert.equal(container.querySelector('.composer-goal-elapsed')!.textContent, '2m')
  await render({ status: 'complete', active_seconds: 120 })
  assert.equal(container.querySelector('.composer-goal-tokens'), null)
  assert.equal(container.querySelector('.composer-goal-elapsed')!.textContent, '2m')
  await render({ status: 'budget_limited' })
  assert.equal(container.querySelector('.composer-goal-tokens'), null, '没有 Token 预算时不显示用量比例')
  assert.equal(container.querySelector('.composer-goal-elapsed'), null)
})

test('停止原因留在状态提示里，卡片不再展开说明和下一步', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let resource: typeof zhCN | typeof enUS = zhCN
  const translate = (key: string) => key.split('.').reduce<any>((value, part) => value?.[part], resource) ?? key
  const loader = createSourceLoader({
    'react-i18next': { useTranslation: () => ({ i18n: { language: 'en-US' }, t: translate }) },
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
  await render({ status: 'blocked', reason_code: 'usage_unknown', usage_uncertain: true })
  assert.equal(container.querySelector('.composer-goal-notice'), null)
  assert.equal(container.querySelector('button[aria-label="展开目标详情"]'), null)
  assert.ok(container.querySelector('.composer-goal-state')!.getAttribute('title')!.includes(zhCN.goal.stopReasons.usage_unknown))
  const resume = () => [...container.querySelectorAll('button')].find(button => button.textContent === translate('goal.resume'))
  assert.ok(resume())
  await React.act(async () => resume()!.click())
  assert.deepEqual(actions, ['resume'])
  await render({ status: 'budget_limited', reason_code: 'token_budget' })
  assert.equal(resume(), undefined)
  resource = enUS
  await render({ status: 'blocked', reason_code: 'usage_unknown' })
  assert.equal(container.querySelector('.composer-goal-state')!.textContent, 'Goal blocked')
  assert.ok(container.querySelector('.composer-goal-state')!.getAttribute('title')!.includes(enUS.goal.stopReasons.usage_unknown))
})

test('persistent state versions reject delayed snapshots even across different goals', () => {
  const current = snapshot({ goal_id: 'new-goal', state_version: 12 })
  assert.equal(latestGoal(current, snapshot({ state_version: 11 })), current)
  const cleared = snapshot({ goal_id: current.goal_id, state_version: 13, is_current: false })
  assert.equal(latestGoal(current, cleared), cleared)
  assert.equal(latestGoal(cleared, snapshot({ state_version: 5 })), cleared)
  assert.equal(latestGoal(current, null), null)
})
