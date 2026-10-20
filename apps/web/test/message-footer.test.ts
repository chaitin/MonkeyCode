/**
 * [INPUT]: 依赖消息页脚组件、翻译替身与浏览器 DOM。
 * [OUTPUT]: 验证页脚用时的显示条件与流式中已用时的计时方式。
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
  return loader.load(loader.source('features/sessions/MessageMetadata.tsx')) as { MessageFooter: React.ComponentType<{ message: ViewMessage }>; MessageElapsed: React.ComponentType<{ message: ViewMessage }> }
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
  // 时间和用时相邻，样式用相邻选择器补间隔点
  assert.equal(container.querySelector('.message-time + .message-duration') !== null, true)
  await render(React.createElement(MessageFooter, { message: { ...reply, endedAt: undefined } }))
  assert.equal(durationText(container), null)
  await render(React.createElement(MessageFooter, { message: { id: 'u', role: 'user', at: 1_000_000, startedAt: 1, endedAt: 2, parts: [{ type: 'text', text: 'hi' }] } }))
  assert.equal(durationText(container), null)
})

test('the streaming footer counts from the runtime start and keeps ticking on the local clock without double counting new chunks', async (t) => {
  // runtime 时钟和本机时钟故意错开：本机 now 从 50s 开始，runtime 的起点在 1s
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 50_000 })
  const { MessageElapsed } = load()
  const { container, render } = await mount(t)
  const streaming: ViewMessage = { id: 'a', role: 'assistant', at: 81_000, startedAt: 1_000, parts: [{ type: 'text', text: 'wor' }] }
  await render(React.createElement(MessageElapsed, { message: streaming }))
  // 走字本身就说明还在跑，不再挂转圈；整屏的动画只留给输入框上方的状态行
  assert.equal(container.querySelector('[role="status"]') !== null, true)
  assert.equal(container.querySelector('[data-spinner]'), null)
  assert.equal(durationText(container), 'session.elapsed duration=session.duration.minutes count=1 session.duration.seconds count=20')
  // 本机过了 3 秒：runtime 没有新内容，照样走字
  await React.act(async () => { t.mock.timers.tick(3_000) })
  assert.equal(durationText(container), 'session.elapsed duration=session.duration.minutes count=1 session.duration.seconds count=23')
  // 新内容到达，runtime 时间推进到 89s：以它为准重新起算，之前本机补的 3 秒不再叠加
  await render(React.createElement(MessageElapsed, { message: { ...streaming, at: 90_000 } }))
  assert.equal(durationText(container), 'session.elapsed duration=session.duration.minutes count=1 session.duration.seconds count=29')
  await React.act(async () => { t.mock.timers.tick(1_000) })
  assert.equal(durationText(container), 'session.elapsed duration=session.duration.minutes count=1 session.duration.seconds count=30')
  // 老运行时没有起点：不显示
  await render(React.createElement(MessageElapsed, { message: { ...streaming, startedAt: undefined } }))
  assert.equal(container.querySelector('[role="status"]'), null)
})
