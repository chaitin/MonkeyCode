/**
 * [INPUT]: 依赖消息页脚组件、翻译替身与浏览器 DOM。
 * [OUTPUT]: 验证完成回复在过程收起时只复制最终正文，保留 Markdown、分段回复与中断时已有正文；覆盖发送与结束时间的本地跨日与跨年显示、午夜时已挂载的时间与日期分隔更新、活动计时及等待判定。
 * [POS]: 消息页脚回归；通过 DOM 点击验证复制范围，用 Node 的假时钟验证活动计时。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import type { ViewMessage } from '../src/features/sessions/types.ts'

const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children)

function load() {
  const loader = createSourceLoader({
    './ChatForkButton': { ChatForkButton: () => null },
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/tooltip': { Tooltip: Passthrough, TooltipContent: () => null, TooltipTrigger: ({ render, children }: { render: React.ReactElement; children?: React.ReactNode }) => React.cloneElement(render, undefined, children) },
    '@monkeyai/ui/components/spinner': { Spinner: () => React.createElement('span', { 'data-spinner': '' }) },
    './message-metadata.css': {},
  })
  return loader.load(loader.source('features/sessions/MessageMetadata.tsx')) as Pick<typeof import('../src/features/sessions/MessageMetadata.tsx'), 'MessageFooter' | 'MessageDateSeparator'> & { MessageActivity: React.ComponentType<any> }
}

async function mount(t: { after(fn: () => Promise<void> | void): void }) {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  return { container, render: (element: React.ReactElement) => React.act(async () => root.render(element)) }
}

const durationText = (container: HTMLElement) => container.querySelector('.message-duration')?.textContent ?? null

test('copying a completed reply excludes folded progress and preserves the final Markdown and file link', async t => {
  const { MessageFooter } = load()
  const { container, render } = await mount(t)
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text) } } })
  const answer = '## 结果\n\n```ts\nconst ok = true\n```\n\n[下载图片](./result.jpg)'
  const reply: ViewMessage = { id: 'a', role: 'assistant', at: 3_000, endedAt: 3_000, parts: [
    { type: 'text', text: '我先检查生成结果。' },
    { type: 'thought', text: '内部思考。' },
    { type: 'tool_call', toolCallId: 'read' },
    { type: 'text', text: '图片已经找到，正在准备下载链接。' },
    { type: 'tool_call', toolCallId: 'link' },
    { type: 'text', text: answer },
    { type: 'file', name: 'result.jpg', uri: '/w/result.jpg' },
    { type: 'compaction', kind: 'auto', tokensSaved: 100 },
    { type: 'error', reason: '附件暂时无法读取' },
  ] }
  const before = structuredClone(reply)
  const toolCalls = {
    read: { id: 'read', name: 'Read', title: '读取图片', status: 'completed' as const, output: '内部工具输出' },
    link: { id: 'link', name: 'Bash', title: '准备下载链接', status: 'completed' as const },
  }
  await render(React.createElement(MessageFooter, { message: reply, toolCalls }))
  await React.act(async () => { container.querySelector<HTMLButtonElement>('.message-copy')!.click() })
  assert.deepEqual(copied, [answer])
  assert.equal(container.querySelector('.message-copy')!.getAttribute('data-state'), 'copied')
  assert.deepEqual(reply, before, '复制不修改历史或附件')
})

for (const scenario of ['unfinished', 'continued', 'interrupted', 'user', 'hidden-plan'] as const) {
  test(`copy preserves the correct reply scope: ${scenario}`, async t => {
    const { MessageFooter } = load()
    const { container, render } = await mount(t)
    const copied: string[] = []
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text) } } })
    const reply: ViewMessage = { id: 'a', role: scenario === 'user' ? 'user' : 'assistant', at: 3_000, endedAt: scenario === 'unfinished' ? undefined : 3_000, parts: [
      { type: 'text', text: '前一段文字。' },
      { type: 'tool_call', toolCallId: 'read' },
      { type: 'text', text: '最后一段文字。' },
    ] }
    if (scenario === 'interrupted') reply.parts.push({ type: 'tool_call', toolCallId: 'pending' }, { type: 'error', reason: '已停止' })
    if (scenario === 'hidden-plan') reply.parts.push({ type: 'tool_call', toolCallId: 'plan' }, { type: 'text', text: '\n  ' })
    const toolCalls = {
      read: { id: 'read', name: 'Read', title: '读取', status: 'completed' as const },
      pending: { id: 'pending', name: 'Bash', title: '执行', status: 'failed' as const },
      plan: { id: 'plan', name: 'TodoWrite', title: '计划', status: 'completed' as const },
    }
    await render(React.createElement(MessageFooter, { message: reply, toolCalls, continued: scenario === 'continued' }))
    await React.act(async () => { container.querySelector<HTMLButtonElement>('.message-copy')!.click() })
    assert.deepEqual(copied, [scenario === 'hidden-plan' ? '最后一段文字。' : '前一段文字。\n\n最后一段文字。'])
  })
}

test('the finished footer shows the duration only for assistant messages that carry both timestamps', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const { MessageFooter } = load()
  const { container, render } = await mount(t)
  const reply: ViewMessage = { id: 'a', role: 'assistant', at: 1_000_000, startedAt: 829_000, endedAt: 1_000_000, parts: [{ type: 'text', text: 'done' }] }
  await render(React.createElement(MessageFooter, { message: reply }))
  assert.equal(durationText(container), 'session.duration.label duration=session.duration.minutes count=2session.duration.seconds count=51')
  // 时间和用时相邻，样式用相邻选择器补间隔点；回复的时间写明是结束时刻，取 runtime 记的结束时间
  assert.equal(container.querySelector('.message-time + .message-duration') !== null, true)
  const ended = new Date(1_000_000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  assert.equal(container.querySelector('.message-time')?.textContent, `session.endedAt time=${ended}`)
  await render(React.createElement(MessageFooter, { message: reply, continued: true }))
  assert.equal(container.querySelector('.message-time')?.textContent, `session.segmentEndedAt time=${ended}`, '插入补充消息只结束当前分段')
  await render(React.createElement(MessageFooter, { message: { ...reply, endedAt: undefined } }))
  assert.equal(durationText(container), null)
  assert.equal(container.querySelector('.message-time')?.textContent, ended, '没有结束时间时不能把最后输出时间标成已结束')
  await render(React.createElement(MessageFooter, { message: { id: 'u', role: 'user', at: 1_000_000, startedAt: 1, endedAt: 2, parts: [{ type: 'text', text: 'hi' }] } }))
  assert.equal(durationText(container), null)
  assert.equal(container.querySelector('time')?.dateTime, new Date(1_000_000).toISOString(), '用户消息取发送时刻')
})

test('用户发送与助手结束时间在本地当天只显示时分，跨日补月日，跨年补年份', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 2, 0, 5) })
  const { MessageFooter } = load()
  const { container, render } = await mount(t)
  for (const [date, expected] of [
    [new Date(2026, 0, 2, 0, 0), '00:00'],
    [new Date(2026, 0, 1, 23, 59), '1月1日 23:59'],
    [new Date(2025, 11, 31, 14, 5), '2025年12月31日 14:05'],
  ] as const) {
    await render(React.createElement(MessageFooter, { message: { id: 'u', role: 'user', at: date.getTime(), parts: [] } }))
    assert.equal(container.querySelector('time')?.textContent, expected)
    const reply: ViewMessage = { id: 'a', role: 'assistant', at: 0, endedAt: date.getTime(), parts: [] }
    await render(React.createElement(MessageFooter, { message: reply }))
    assert.equal(container.querySelector('time')?.textContent, `session.endedAt time=${expected}`)
    await render(React.createElement(MessageFooter, { message: reply, continued: true }))
    assert.equal(container.querySelector('time')?.textContent, `session.segmentEndedAt time=${expected}`)
  }
})

test('会话打开跨过新年午夜时，发送时间、结束时间和日期分隔同步更新', async t => {
  const sent = new Date(2025, 11, 31, 23, 59, 59)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: sent })
  const { MessageFooter, MessageDateSeparator } = load()
  const { container, render } = await mount(t)
  const at = sent.getTime()
  await render(React.createElement(React.Fragment, null,
    React.createElement(MessageDateSeparator, { at }),
    React.createElement(MessageFooter, { message: { id: 'u', role: 'user', at, parts: [] } }),
    React.createElement(MessageFooter, { message: { id: 'a', role: 'assistant', at, endedAt: at, parts: [] } }),
  ))
  const times = () => Array.from(container.querySelectorAll('.message-time'), node => node.textContent)
  assert.deepEqual(times(), ['23:59', 'session.endedAt time=23:59'])
  assert.equal(container.querySelector('.message-date-separator')?.textContent, 'nav.today')
  await React.act(async () => { t.mock.timers.tick(1000) })
  assert.deepEqual(times(), ['2025年12月31日 23:59', 'session.endedAt time=2025年12月31日 23:59'])
  assert.equal(container.querySelector('.message-date-separator')?.textContent, 'nav.yesterday')
})

test('活动行的圆点收至 4px，整组 14px，节点中心和文字位置保持不变', async t => {
  const { MessageActivity } = load()
  const { container, render } = await mount(t)
  const sheet = document.createElement('style')
  sheet.textContent = [
    readFileSync(new URL('../src/shared/ui/activity.css', import.meta.url), 'utf8'),
    readFileSync(new URL('../src/features/sessions/message-metadata.css', import.meta.url), 'utf8'),
  ].join('\n')
  document.head.append(sheet)
  t.after(() => sheet.remove())
  await render(React.createElement(MessageActivity, { activity: { phase: { kind: 'working' }, busy: false } }))
  const glyph = container.querySelector<HTMLElement>('.activity-glyph')!
  const style = window.getComputedStyle(glyph)
  assert.equal(style.gridTemplateColumns, 'repeat(3, 4px)')
  assert.equal(style.gridAutoRows, '4px')
  assert.equal(style.gap, '1px')
  const size = 3 * parseFloat(style.gridAutoRows) + 2 * parseFloat(style.gap)
  assert.equal(size, 14)
  assert.equal(parseFloat(style.marginLeft) + size / 2, 11, '仍对齐距左 11px 的步骤节点中心')
  assert.equal(parseFloat(style.marginLeft) + size + parseFloat(style.marginRight), 22, '文字前面的占位宽度不变')
  assert.equal(window.getComputedStyle(glyph.firstElementChild!).borderRadius, '50%')
})

test('the activity line remains available before any assistant content arrives', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 50_000 })
  const { MessageActivity } = load()
  const { container, render } = await mount(t)
  const activity = { phase: { kind: 'working' }, busy: false }
  await render(React.createElement(MessageActivity, { activity }))
  assert.equal(container.querySelector('.message-activity-verb')?.textContent, 'session.activity.working')
  assert.equal(container.querySelector('.message-activity-time'), null, '没有运行时起点时不伪造用时')
  await React.act(async () => { t.mock.timers.tick(20_000) })
  assert.equal(container.querySelector('.message-activity-verb')?.textContent, 'session.activity.waiting')
  const message: ViewMessage = { id: 'u-steer', role: 'user', at: 80_000, origin: { type: 'steer', state: 'received' }, parts: [{ type: 'text', text: '补充指令' }] }
  await render(React.createElement(MessageActivity, { message, activity }))
  assert.equal(container.querySelector('.message-activity-verb')?.textContent, 'session.activity.working')
  assert.equal(container.querySelector('.message-activity-detail'), null)
  await render(React.createElement(MessageActivity, { activity, stage: 'skill' }))
  assert.equal(container.querySelector('.message-activity-verb')?.textContent, 'session.activity.stage.skill', '客户端还在等技能时要说这一步，不能写成正在处理')
  await React.act(async () => { t.mock.timers.tick(20_000) })
  assert.equal(container.querySelector('.message-activity-verb')?.textContent, 'session.activity.stage.skill', '准备步骤还在进行，不能改口说在等模型')
  await render(React.createElement(MessageActivity, { activity }))
  assert.equal(container.querySelector('.message-activity-verb')?.textContent, 'session.activity.working', '准备耗时不能算进模型等待时间')
})

test('preparation never borrows elapsed time from the previous completed reply', async t => {
  const { MessageActivity } = load()
  const { container, render } = await mount(t)
  const message: ViewMessage = { id: 'previous', role: 'assistant', at: 90_000, startedAt: 1_000, endedAt: 90_000, parts: [{ type: 'text', text: '上一轮已完成' }] }
  await render(React.createElement(MessageActivity, { message, activity: { phase: { kind: 'working' }, busy: false }, stage: 'session' }))
  assert.equal(Boolean(container.querySelector('.message-activity-time')), false)
})

test('the activity line counts the whole turn from the runtime start and keeps ticking without double counting new chunks', async (t) => {
  // runtime 时钟和本机时钟故意错开：本机 now 从 50s 开始，runtime 的起点在 1s
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 50_000 })
  const { MessageActivity } = load()
  const { container, render } = await mount(t)
  const streaming: ViewMessage = { id: 'a', role: 'assistant', at: 81_000, startedAt: 1_000, parts: [{ type: 'text', text: 'wor' }] }
  const activity = { phase: { kind: 'replying' }, busy: false }
  const show = (message: ViewMessage) => render(React.createElement(MessageActivity, { message, activity }))
  const time = () => container.querySelector('.message-activity-time')?.textContent ?? null
  await show(streaming)
  // 活动行：外圈绕亮的九宫格 + 阶段动词，不用转圈；正中心不参与
  const line = container.querySelector('[role="status"].message-activity')!
  const glyph = line.querySelector('.activity-glyph[aria-hidden="true"]')
  assert.equal(glyph?.children.length, 9)
  assert.equal(glyph?.children[4]?.hasAttribute('data-hole'), true)
  assert.equal(line.querySelector('.message-activity-verb')?.textContent, 'session.activity.replying')
  assert.equal(container.querySelector('[data-spinner]'), null)
  assert.equal(time(), 'session.duration.minutes count=1session.duration.seconds count=20')
  // 本机过了 3 秒：runtime 没有新内容，照样走字
  await React.act(async () => { t.mock.timers.tick(3_000) })
  assert.equal(time(), 'session.duration.minutes count=1session.duration.seconds count=23')
  // 新内容到达，runtime 时间推进到 89s：以它为准重新起算，之前本机补的 3 秒不再叠加
  await show({ ...streaming, at: 90_000 })
  assert.equal(time(), 'session.duration.minutes count=1session.duration.seconds count=29')
  await React.act(async () => { t.mock.timers.tick(1_000) })
  assert.equal(time(), 'session.duration.minutes count=1session.duration.seconds count=30')
  // 老运行时没有起点：照样说在做什么，只是不显示用时
  await show({ ...streaming, startedAt: undefined })
  assert.equal(time(), null)
  assert.equal(container.querySelector('.message-activity-verb')?.textContent, 'session.activity.replying')
})

test('the activity line keeps its waiting state without extra timers or stop advice', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 50_000 })
  const { MessageActivity } = load()
  const { container, render } = await mount(t)
  const message: ViewMessage = { id: 'a', role: 'assistant', at: 50_000, startedAt: 40_000, parts: [{ type: 'thought', text: '想' }] }
  const show = (activity: Record<string, unknown>, extra: Record<string, unknown> = {}) => render(React.createElement(MessageActivity, { message, activity, ...extra }))
  const thinking = { phase: { kind: 'thinking' }, busy: false }
  const verb = () => container.querySelector('.message-activity-verb')?.textContent
  const detail = () => container.querySelector('.message-activity-detail')?.textContent
  const stalled = () => container.querySelector('.message-activity')?.hasAttribute('data-stalled')
  await show(thinking)
  assert.equal(verb(), 'session.activity.thinking')
  assert.equal(detail(), undefined, '正常输出时只显示状态和用时')
  await React.act(async () => { t.mock.timers.tick(19_000) })
  assert.equal(stalled(), false)
  // 20 秒没有新内容：保留等待模型状态和变黄标记，不追加等待计时
  await React.act(async () => { t.mock.timers.tick(1_000) })
  assert.equal(stalled(), true)
  assert.equal(verb(), 'session.activity.waiting')
  assert.equal(detail(), undefined, '等待时仍只显示状态和整轮用时')
  assert.equal(container.querySelector('.message-activity-nudge'), null)
  // 超过两分钟也不追加停止建议，保留等待状态和整轮用时
  await React.act(async () => { t.mock.timers.tick(100_000) })
  assert.equal(container.querySelector('.message-activity-nudge'), null)
  assert.equal(stalled(), true)
  assert.equal(verb(), 'session.activity.waiting')
  assert.equal(container.textContent, 'session.activity.waitingsession.duration.minutes count=2session.duration.seconds count=10', '长等待只显示状态和整轮用时')

  // 新内容到达：等待状态随消息时间刷新消失
  await show(thinking, { message: { ...message, at: Date.now(), parts: [{ type: 'thought', text: '继续检查' }] } })
  assert.equal(stalled(), false)
  assert.equal(verb(), 'session.activity.thinking')
  assert.equal(detail(), undefined)
  assert.equal(container.querySelector('.message-activity-nudge'), null)

  // 工具在跑：没有新内容是正常的，说在跑的工具，不算在等模型
  await show({ phase: { kind: 'tool', action: 'command' }, busy: true })
  assert.equal(stalled(), false)
  assert.equal(verb(), 'session.activity.tool action=tools.actions.command')
  await React.act(async () => { t.mock.timers.tick(180_000) })
  assert.equal(stalled(), false, '长命令跑多久都不算卡')
  // 工具跑完从头起算：不会因为之前那三分钟立刻被说成在等模型
  await show({ phase: { kind: 'working' }, busy: false })
  assert.equal(stalled(), false)
  assert.equal(verb(), 'session.activity.working')

  // 在等用户授权：说清楚在等谁，多久都不算在等模型；没有东西在跑，星形停下、动词不扫光
  await show(thinking, { attention: 'awaitingApproval' })
  await React.act(async () => { t.mock.timers.tick(60_000) })
  assert.equal(verb(), 'composer.activity.awaitingApproval')
  assert.equal(stalled(), false)
  assert.equal(container.querySelector('.message-activity')?.hasAttribute('data-paused'), true)
  assert.equal(container.querySelector('.message-activity-verb')?.classList.contains('activity-shine'), false)
  await show(thinking)
  assert.equal(container.querySelector('.message-activity')?.hasAttribute('data-paused'), false)
  assert.equal(container.querySelector('.message-activity-verb')?.classList.contains('activity-shine'), true)
})
