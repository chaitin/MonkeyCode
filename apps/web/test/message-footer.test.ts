/**
 * [INPUT]: 依赖消息页脚组件、翻译替身与浏览器 DOM。
 * [OUTPUT]: 验证页脚、活动行计时、实际检查操作与等待判定，区分工具执行和最近完成。
 * [POS]: 助手消息用时回归；用 Node 的假时钟推进秒数。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import type { ViewMessage } from '../src/features/sessions/types.ts'

const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children)

function load() {
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => React.createElement('button', props, children) },
    '@monkeyai/ui/components/tooltip': { Tooltip: Passthrough, TooltipContent: () => null, TooltipTrigger: ({ render, children }: { render: React.ReactElement; children?: React.ReactNode }) => React.cloneElement(render, undefined, children) },
    '@monkeyai/ui/components/spinner': { Spinner: () => React.createElement('span', { 'data-spinner': '' }) },
    './message-metadata.css': {},
  })
  return loader.load(loader.source('features/sessions/MessageMetadata.tsx')) as { MessageFooter: React.ComponentType<{ message: ViewMessage; continued?: boolean }>; MessageActivity: React.ComponentType<any> }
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

test('the finished footer shows the duration only for assistant messages that carry both timestamps', async (t) => {
  const { MessageFooter } = load()
  const { container, render } = await mount(t)
  const reply: ViewMessage = { id: 'a', role: 'assistant', at: 1_000_000, startedAt: 829_000, endedAt: 1_000_000, parts: [{ type: 'text', text: 'done' }] }
  await render(React.createElement(MessageFooter, { message: reply }))
  assert.equal(durationText(container), 'session.duration.label duration=session.duration.minutes count=2 session.duration.seconds count=51')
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
  assert.equal(container.querySelector('.message-time')?.textContent, ended, '用户消息是发送时刻，只放时间')
})

test('the activity line remains available before any assistant content arrives', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 50_000 })
  const { MessageActivity } = load()
  const { container, render } = await mount(t)
  const activity = { phase: { kind: 'working' }, busy: false, chars: 0 }
  await render(React.createElement(MessageActivity, { activity }))
  assert.equal(container.querySelector('.message-activity-verb')?.textContent, 'session.activity.working')
  assert.equal(container.querySelector('.message-activity-time'), null, '没有运行时起点时不伪造用时')
  await React.act(async () => { t.mock.timers.tick(20_000) })
  assert.equal(container.querySelector('.message-activity-verb')?.textContent, 'session.activity.waiting')
  const message: ViewMessage = { id: 'u-steer', role: 'user', at: 80_000, origin: { type: 'steer', state: 'received' }, parts: [{ type: 'text', text: '补充指令' }] }
  await render(React.createElement(MessageActivity, { message, activity }))
  assert.equal(container.querySelector('.message-activity-verb')?.textContent, 'session.activity.working')
  assert.equal(container.querySelector('.message-activity-detail'), null)
})

test('video verification remains visible through tool execution, model waits and failures', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 50_000 })
  const { MessageActivity } = load()
  const loader = createSourceLoader({})
  const { replyActivity } = loader.load(loader.source('features/sessions/reply-activity.ts'))
  const { container, render } = await mount(t)
  const message: ViewMessage = { id: 'a', role: 'assistant', at: 50_000, startedAt: 40_000, parts: [{ type: 'tool_call', toolCallId: 'program' }, { type: 'tool_call', toolCallId: 'check' }] }
  const check = { id: 'check', name: 'Bash', title: 'Bash', parentToolCallId: 'program', input: { command: 'ffmpeg private-source.mp4 contact.jpg', description: '抽帧并核对视频画面' } }
  const show = (status: string, attention?: string, current = message) => render(React.createElement(MessageActivity, {
    message: current, attention,
    activity: replyActivity(current.parts, {
      program: { id: 'program', name: 'ExecuteCode', title: 'ExecuteCode', status: status === 'in_progress' ? 'in_progress' : 'completed' },
      check: { ...check, status },
    }),
  }))
  const operation = () => container.querySelector('.message-activity-operation')?.textContent ?? null
  await show('in_progress')
  assert.equal(operation(), 'session.activity.currentOperation operation=抽帧并核对视频画面')
  await React.act(async () => { t.mock.timers.tick(60_000) })
  assert.equal(container.querySelector('.message-activity')?.hasAttribute('data-stalled'), false)
  assert.equal(operation()?.includes('private-source'), false, '默认反馈不泄漏原始命令')
  await show('completed')
  assert.equal(operation(), 'session.activity.recentOperation operation=抽帧并核对视频画面')
  await React.act(async () => { t.mock.timers.tick(20_000) })
  assert.equal(container.querySelector('.message-activity-verb')?.textContent, 'session.activity.waiting')
  assert.equal(operation(), 'session.activity.recentOperation operation=抽帧并核对视频画面', '等待模型时仍能看见刚才做了什么')
  await show('failed')
  assert.equal(operation(), 'session.activity.failedOperation operation=抽帧并核对视频画面')
  await show('in_progress', 'awaitingApproval')
  assert.equal(operation(), null, '等待授权时不冒称操作已经在执行')
  await show('completed', undefined, { ...message, parts: [...message.parts, { type: 'text', text: '核对完成' }] })
  assert.equal(operation(), null, '新回复到达后清除过期操作')
})

test('the activity line counts the whole turn from the runtime start and keeps ticking without double counting new chunks', async (t) => {
  // runtime 时钟和本机时钟故意错开：本机 now 从 50s 开始，runtime 的起点在 1s
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 50_000 })
  const { MessageActivity } = load()
  const { container, render } = await mount(t)
  const streaming: ViewMessage = { id: 'a', role: 'assistant', at: 81_000, startedAt: 1_000, parts: [{ type: 'text', text: 'wor' }] }
  const activity = { phase: { kind: 'replying' }, busy: false, chars: 3 }
  const show = (message: ViewMessage) => render(React.createElement(MessageActivity, { message, activity }))
  const time = () => container.querySelector('.message-activity-time')?.textContent ?? null
  await show(streaming)
  // 活动行：依次亮起的四点阵 + 阶段动词，不用转圈
  const line = container.querySelector('[role="status"].message-activity')!
  assert.equal(line.querySelector('.activity-glyph[aria-hidden="true"]')?.children.length, 4)
  assert.equal(line.querySelector('.message-activity-verb')?.textContent, 'session.activity.replying')
  assert.equal(container.querySelector('[data-spinner]'), null)
  assert.equal(time(), 'session.duration.minutes count=1 session.duration.seconds count=20')
  // 本机过了 3 秒：runtime 没有新内容，照样走字
  await React.act(async () => { t.mock.timers.tick(3_000) })
  assert.equal(time(), 'session.duration.minutes count=1 session.duration.seconds count=23')
  // 新内容到达，runtime 时间推进到 89s：以它为准重新起算，之前本机补的 3 秒不再叠加
  await show({ ...streaming, at: 90_000 })
  assert.equal(time(), 'session.duration.minutes count=1 session.duration.seconds count=29')
  await React.act(async () => { t.mock.timers.tick(1_000) })
  assert.equal(time(), 'session.duration.minutes count=1 session.duration.seconds count=30')
  // 老运行时没有起点：照样说在做什么，只是不显示用时
  await show({ ...streaming, startedAt: undefined })
  assert.equal(time(), null)
  assert.equal(container.querySelector('.message-activity-verb')?.textContent, 'session.activity.replying')
})

test('the activity line shows output while it grows, and says it is waiting once nothing new arrives for 20 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 50_000 })
  const { MessageActivity } = load()
  const { container, render } = await mount(t)
  const message: ViewMessage = { id: 'a', role: 'assistant', at: 50_000, startedAt: 40_000, parts: [{ type: 'thought', text: '想' }] }
  const show = (activity: Record<string, unknown>, extra: Record<string, unknown> = {}) => render(React.createElement(MessageActivity, { message, activity, ...extra }))
  const thinking = { phase: { kind: 'thinking' }, busy: false, chars: 2340 }
  const verb = () => container.querySelector('.message-activity-verb')?.textContent
  const detail = () => container.querySelector('.message-activity-detail')?.textContent
  const stalled = () => container.querySelector('.message-activity')?.hasAttribute('data-stalled')
  await show(thinking)
  assert.equal(verb(), 'session.activity.thinking')
  assert.equal(detail(), 'session.activity.output count=2340 formatted=2,340', '字数在涨就说明模型在出内容')
  await React.act(async () => { t.mock.timers.tick(19_000) })
  assert.equal(stalled(), false)
  // 20 秒没有新内容：改说在等模型，并给出多久没有新内容；字数不再显示
  await React.act(async () => { t.mock.timers.tick(1_000) })
  assert.equal(stalled(), true)
  assert.equal(verb(), 'session.activity.waiting')
  assert.equal(detail(), 'session.activity.quiet duration=session.duration.seconds count=20')
  assert.equal(container.querySelector('.message-activity-nudge'), null)
  // 两分钟：补一句可以继续等或停止
  await React.act(async () => { t.mock.timers.tick(100_000) })
  assert.equal(container.querySelector('.message-activity-nudge')?.textContent, 'session.activity.nudge')

  // 工具在跑：没有新内容是正常的，说在跑的工具，不算在等模型
  await show({ phase: { kind: 'tool', action: 'command' }, busy: true, chars: 2340 })
  assert.equal(stalled(), false)
  assert.equal(verb(), 'session.activity.tool action=tools.actions.command')
  await React.act(async () => { t.mock.timers.tick(180_000) })
  assert.equal(stalled(), false, '长命令跑多久都不算卡')
  // 工具跑完从头起算：不会因为之前那三分钟立刻被说成在等模型
  await show({ phase: { kind: 'working' }, busy: false, chars: 2340 })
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
