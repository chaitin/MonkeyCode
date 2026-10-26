import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import * as errors from '../src/shared/errors.ts'
import { activeOutlineIndex, dotFor, dotIndices, nearBottom, outlineEntries, outlineText, pageOffset } from '../src/features/sessions/outline.ts'

// 对话大纲：刻度标位置，悬停展开完整轮次列表，点击跳到对应消息，
// 不在当前历史页的先换页再滚；助手流式输出不触发重渲染。

const user = (id: string, text: string, files = 0) => ({
  id,
  role: 'user' as const,
  at: 1,
  parts: [...(text ? [{ type: 'text' as const, text }] : []), ...Array.from({ length: files }, (_, i) => ({ type: 'file' as const, uri: `file:///${i}`, name: `f${i}.txt` }))],
})
const assistant = (id: string, text: string) => ({ id, role: 'assistant' as const, at: 1, parts: [{ type: 'text' as const, text }] })
const rect = (top: number) => () => ({ top, bottom: top + 40, left: 0, right: 0, width: 0, height: 40, x: 0, y: top, toJSON: () => ({}) })

test('outline entries put the whole-session list first, append unknown local user messages and keep their identity', () => {
  const remote = [
    { id: 'u0', at: 5, text: '  第 0 轮\n\n很长  的问题 ', attachments: 0, cursor: 'c0' },
    { id: 'u1', at: 6, text: 'x'.repeat(200), attachments: 0, cursor: null },
  ]
  const local = user('u9', '  帮我看看\n\n这个  文件 ')
  const messages = [user('u1', 'x'.repeat(200)), assistant('a1', 'ok'), local, assistant('a9', 'done'), user('u10', '', 2)]
  const entries = outlineEntries(remote, messages)
  assert.deepEqual(entries.map((entry) => [entry.id, entry.text.length > 30 ? entry.text.length : entry.text, entry.attachments, entry.cursor]), [
    ['u0', '第 0 轮 很长 的问题', 0, 'c0'],
    ['u1', 120, 0, null],
    ['u9', '帮我看看 这个 文件', 0, null],
    ['u10', '', 2, null],
  ])
  assert.ok(entries[1].text.endsWith('…'))
  // 助手消息换了新对象、大纲数组没变：条目对象复用，浅比较后相等
  const again = outlineEntries(remote, [messages[0], assistant('a1', 'ok!'), local, assistant('a9', 'done!'), messages[4]])
  assert.equal(again[0], entries[0])
  assert.equal(again[2], entries[2])
  assert.deepEqual(outlineEntries(undefined, [local]).map((entry) => entry.id), ['u9'], 'before the outline arrives the loaded page is all there is')
  assert.equal(outlineEntries(undefined, [assistant('a', 'x')]), outlineEntries([], []), 'no turns share one empty array')
  assert.equal(outlineText({ parts: [{ type: 'text', text: 'y'.repeat(200) }] }).length, 120)
  assert.equal(pageOffset(entries, ['u1', 'u9']), 1, 'the loaded page starts at its first row')
  assert.equal(pageOffset(entries, ['unknown', 'u10']), 2, 'unknown first row: the page is the tail')
  assert.equal(pageOffset(entries, []), 0)
})

test('the active turn is the last one that starts above the reference line, or the newest at the bottom', () => {
  assert.equal(activeOutlineIndex([], 100), -1)
  assert.equal(activeOutlineIndex([300, 600], 100), 0, 'nothing above the line yet: first turn')
  assert.equal(activeOutlineIndex([-200, 50, 400], 100), 1)
  assert.equal(activeOutlineIndex([-900, -300, -10], 100), 2)
  assert.equal(activeOutlineIndex([-200, 50, 400], 100, true), 2, 'at the bottom the newest turn is current')
})

test('long sessions show a sampled rail: at most twelve dots, first and last always present, the current turn maps to the nearest earlier dot', () => {
  assert.deepEqual(dotIndices(5), [0, 1, 2, 3, 4])
  assert.deepEqual(dotIndices(12), Array.from({ length: 12 }, (_, i) => i))
  const sampled = dotIndices(40)
  assert.equal(sampled.length, 12)
  assert.equal(sampled[0], 0)
  assert.equal(sampled.at(-1), 39)
  assert.deepEqual(sampled, [...new Set(sampled)].sort((a, b) => a - b), 'strictly increasing without duplicates')
  assert.equal(dotFor(sampled, 39), 39)
  assert.equal(dotFor(sampled, 5), 4, 'a turn between samples lights the earlier dot')
  assert.equal(dotFor(sampled, 0), 0)
  assert.equal(dotFor(sampled, -1), -1)
})

test('the bottom zone tolerates the lag between streamed content and the follow-up scroll', () => {
  assert.equal(nearBottom(0, 600, 600), true, 'nothing to scroll')
  assert.equal(nearBottom(3200, 600, 3800), true, 'exactly at the bottom')
  assert.equal(nearBottom(3000, 600, 3800), true, 'within a third of the viewport: streaming content has just grown')
  assert.equal(nearBottom(2900, 600, 3800), false, 'scrolled up past the zone: follow the reference line instead')
})

test('the rail covers the whole session, hands jumps to the transcript, and ignores streaming', async (t) => {
  const dom = createMarkdownDom()
  const require = createRequire(import.meta.url)
  const { create } = require('zustand')
  const { methods } = require('@agentclientprotocol/sdk')
  const { createRoot } = await import('react-dom/client')
  let handlers: any
  const loader = createSourceLoader({
    react: React,
    'react/jsx-runtime': await import('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ ...fakeTranslation().useTranslation(), i18n: { language: 'zh-CN' } }) },
    zustand: { create },
    'zustand/react/shallow': await import('zustand/react/shallow'),
    '@/services/acp': { connect: async () => ({ request: async () => ({}) }), disconnect() {}, methods, setHandlers: (value: any) => { handlers = value } },
    '@/shared/errors': errors,
  })
  const { useSessions } = loader.load(loader.source('features/sessions/store.ts'))
  const { ConversationOutline } = loader.load(loader.source('features/sessions/ConversationOutline.tsx'))
  const { emptyView } = loader.load(loader.source('features/sessions/transcript.ts'))
  const outline = [
    { id: 'u0', at: 1, text: '第 0 轮', attachments: 0, cursor: 'c0' },
    { id: 'u1', at: 1, text: 'Hello world', attachments: 0, cursor: 'c1' },
    { id: 'u2', at: 1, text: '', attachments: 1, cursor: null },
  ]
  const calls: unknown[][] = []
  const latestPage = [user('u1', 'Hello world'), assistant('a1', 'Hi'), user('u2', '', 1), assistant('a2', 'Sure')]
  const patch = (change: Record<string, unknown>) => useSessions.setState((state: any) => ({ views: { ...state.views, s: { ...state.views.s, ...change } } }))
  useSessions.setState({
    loadOutline: async (id: string) => { calls.push(['outline', id]); patch({ outline }) },
    revealMessage: (id: string, messageId: string, cursor: string | null) => { calls.push(['reveal', id, messageId, cursor]) },
    views: { s: { ...emptyView('s', '/w'), status: 'running', messages: latestPage } },
  })

  // 消息流替身：滚动容器里只有当前页（u1、u2）的消息行，u0 在更早的页里
  const container = document.createElement('div')
  container.innerHTML = '<div class="chat-scroll"><div data-message-id="u1" data-role="user"></div><div data-message-id="a1" data-role="assistant"></div><div data-message-id="u2" data-role="user"></div></div>'
  const scroller = container.querySelector('.chat-scroll') as HTMLElement
  ;(container.querySelector('[data-message-id="u1"]') as HTMLElement).getBoundingClientRect = rect(500)
  const mount = document.createElement('div')
  container.append(mount)
  document.body.append(container)
  const root = createRoot(mount)
  t.after(async () => {
    await React.act(async () => root.unmount())
    container.remove()
    dom.close()
  })
  let renders = 0
  const transcriptRef = { current: container }
  await React.act(async () =>
    root.render(React.createElement(React.Profiler, { id: 'outline', onRender: () => { renders++ } }, React.createElement(ConversationOutline, { sessionId: 's', transcriptRef }))),
  )
  const dots = () => Array.from(mount.querySelectorAll('.conversation-outline-dot')).map((el) => [el.getAttribute('aria-label'), el.getAttribute('aria-current')])
  const scales = () => Array.from(mount.querySelectorAll('.conversation-outline-dot > span')).map(node => (node as HTMLElement).style.transform)
  const panel = () => mount.querySelector('.conversation-outline-panel')
  const entries = () => Array.from(mount.querySelectorAll('.conversation-outline-entry')).map((el) => [el.querySelector('span')!.textContent, el.getAttribute('aria-current')])
  const pointer = (target: Element, type: string, pointerType = 'mouse', relatedTarget: EventTarget | null = null) => {
    const event = new window.MouseEvent(type, { bubbles: true, relatedTarget })
    Object.defineProperty(event, 'pointerType', { value: pointerType })
    target.dispatchEvent(event)
  }
  const hover = () => React.act(async () => pointer(mount.querySelector('.conversation-outline-dot')!, 'pointerover'))
  assert.deepEqual(calls, [['outline', 's']], 'the whole-session outline is requested once on mount')
  assert.deepEqual(dots(), [
    ['第 0 轮', null],
    ['Hello world', null],
    ['outline.attachments count=1', 'true'],
  ], 'dots cover turns beyond the loaded page; the newest is current at the bottom')
  assert.equal(panel(), null, 'the list only appears on hover')
  assert.equal(mount.querySelector('.conversation-outline-preview'), null, 'a single-turn card is not a substitute for the list')
  assert.deepEqual(scales(), ['scaleX(0.25)', 'scaleX(0.25)', 'scaleX(0.25)'], 'idle ticks have equal lengths even when one turn is current')
  assert.equal(mount.querySelector('.conversation-outline-toggle'), null, 'there is no redundant full-outline entry')

  // 悬停展开全部轮次，不只是这一格的摘要；点列表行跳到尚未加载的历史，列表收起。
  await hover()
  assert.deepEqual(entries().map(([text]) => text), ['第 0 轮', 'Hello world', 'outline.attachments count=1'])
  assert.deepEqual(scales(), ['scaleX(1)', 'scaleX(0.68)', 'scaleX(0.44)'])
  assert.ok(mount.querySelector('.conversation-outline-dot[data-hovered]'))
  await React.act(async () => (mount.querySelector('.conversation-outline-entry') as HTMLButtonElement).click())
  assert.deepEqual(calls.at(-1), ['reveal', 's', 'u0', 'c0'])
  assert.equal(panel(), null)
  assert.equal(mount.querySelector('.conversation-outline-dot[data-hovered]'), null, 'closing the list clears the hover state')
  assert.deepEqual(dots().map(([, current]) => current), ['true', null, null])
  await React.act(async () => (mount.querySelectorAll('.conversation-outline-dot')[1] as HTMLButtonElement).click())
  assert.deepEqual(calls.at(-1), ['reveal', 's', 'u1', 'c1'])

  assert.equal(mount.querySelectorAll('button').length, dots().length, 'the rail contains only turn navigation buttons')
  // 换到更早的区间后，当前轮按已加载区间在大纲里的起点换算
  const olderRow = document.createElement('div')
  olderRow.dataset.messageId = 'u0'
  olderRow.dataset.role = 'user'
  scroller.prepend(olderRow)
  await React.act(async () => patch({ newerCursor: 'after-u0', loading: null, messages: [user('u0', '第 0 轮'), assistant('a0', 'Zero'), ...latestPage.slice(0, 2)] }))
  await React.act(async () => { scroller.dispatchEvent(new window.Event('scroll')); await dom.settle() })
  assert.deepEqual(dots().map(([, current]) => current), [null, 'true', null], 'at the bottom of the loaded range u1 is current')
  olderRow.remove()
  await React.act(async () => patch({ newerCursor: null, messages: latestPage }))
  await React.act(async () => { scroller.dispatchEvent(new window.Event('scroll')); await dom.settle() })

  // 助手正文追加：轮次没变，导航轨一次都不重渲染；新的用户消息在大纲刷新前先追加在末尾
  const before = renders
  await React.act(async () => handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '!' } }, _meta: { messageId: 'a2' } }))
  assert.equal(renders, before)
  await React.act(async () => handlers.onUpdate({ sessionId: 's', update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Next' } }, _meta: { messageId: 'u3' } }))
  assert.deepEqual(dots().map(([label]) => label), ['第 0 轮', 'Hello world', 'outline.attachments count=1', 'Next'])

  // 键盘聚焦展开列表，Esc 收起；鼠标离开稍等一下再收起。
  const keyboardTick = mount.querySelector('.conversation-outline-dot') as HTMLButtonElement
  // jsdom 不跟踪键盘/指针输入模式，只有 focus-visible 的布局边界在这里替换。
  const matches = keyboardTick.matches.bind(keyboardTick)
  Object.defineProperty(keyboardTick, 'matches', { value: (selector: string) => selector === ':focus-visible' || matches(selector) })
  await React.act(async () => keyboardTick.focus())
  assert.ok(panel())
  assert.equal(mount.querySelector('.conversation-outline-preview'), null)
  await React.act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(panel(), null)
  await hover()
  assert.ok(panel())
  await React.act(async () => {
    pointer(mount.querySelector('.conversation-outline-dot')!, 'pointerout', 'mouse', document.body)
    await new Promise((resolve) => setTimeout(resolve, 200))
  })
  assert.equal(panel(), null)
  assert.deepEqual(scales(), Array(4).fill('scaleX(0.25)'), 'leaving the rail restores equal lengths instead of expanding the active turn')

  // 触屏第一次点击展开大纲并不跳转，手指离开不关闭；点列表行才跳，点外部关闭且不阻止原事件。
  const beforeTouch = calls.length
  const secondTick = mount.querySelectorAll('.conversation-outline-dot')[1] as HTMLButtonElement
  await React.act(async () => {
    pointer(secondTick, 'pointerover', 'touch')
    pointer(secondTick, 'pointerdown', 'touch')
    secondTick.click()
    pointer(secondTick, 'pointerout', 'touch', document.body)
  })
  assert.equal(calls.length, beforeTouch, 'the first touch opens the list instead of jumping blind')
  assert.equal(panel()!.querySelector('.conversation-outline-entry[data-hovered] span')!.textContent, 'Hello world')
  await React.act(async () => (panel()!.querySelectorAll('.conversation-outline-entry')[1] as HTMLButtonElement).click())
  assert.deepEqual(calls.at(-1), ['reveal', 's', 'u1', 'c1'])
  assert.equal(panel(), null)
  await hover()
  await React.act(async () => pointer(document.body, 'pointerdown', 'touch'))
  assert.equal(panel(), null)

  // 只有一两轮时导航轨没有导航价值：只占位不显示；凑到三轮（本地刚发出的也算）才出现
  await React.act(async () => patch({ outline: outline.slice(0, 2), messages: latestPage.slice(0, 2) }))
  assert.equal(mount.querySelector('.conversation-outline-dot'), null, 'two turns: no rail')
  assert.ok(mount.querySelector('.conversation-outline[aria-hidden="true"]'), 'the column still reserves its width')
  await React.act(async () => patch({ messages: [...latestPage.slice(0, 2), user('u9', 'Third')] }))
  assert.deepEqual(dots().map(([label]) => label), ['第 0 轮', 'Hello world', 'Third'], 'a third turn, even a local one, brings the rail back')
})
