/**
 * [INPUT]: 依赖真实 DOM 范围、引用卡片和原文导航。
 * [OUTPUT]: 验证跨节点、重复文字、Shadow DOM、控件排除与返回视口偏移。
 * [POS]: 独立引用交互回归；布局由测试显式提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import type { MessageQuote } from '@monkeyai/protocol'

test('正文选段映射重复文字、行内格式和 emoji，排除控件和思考', t => {
  const dom = createMarkdownDom()
  t.after(() => dom.close())
  const loader = createSourceLoader({})
  const { selectedSearchText, searchRanges } = loader.load(loader.source('features/sessions/conversation-search-text.ts')) as typeof import('../src/features/sessions/conversation-search-text')
  const row = document.createElement('div')
  row.innerHTML = '<div>思考不引用</div><div class="conversation-search-text"><p>前缀 😀 <strong>同一句</strong>  同一句 <a href="#">链接</a><button>复制</button></p></div>'
  document.body.append(row)
  const text = row.querySelector('strong')!.nextSibling!
  const range = document.createRange()
  range.setStart(text, 2)
  range.setEnd(row.querySelector('a')!.firstChild!, 2)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  const actual = selectedSearchText(row, selection)
  assert.deepEqual(actual, { text: '同一句 链接', start: 10, end: 16 })
  const highlighted = searchRanges(row, { query: actual!.text, start: actual!.start, end: actual!.end })
  assert.equal(highlighted.map(range => range.toString()).join(''), '同一句 链接')
  const button = row.querySelector('button')!.firstChild!
  range.setStart(button, 0); range.setEnd(button, 2)
  selection.removeAllRanges(); selection.addRange(range)
  assert.equal(selectedSearchText(row, selection), null)
  const another = document.createElement('div')
  another.className = 'conversation-search-text'
  another.textContent = '另一消息'
  document.body.append(another)
  range.setStart(text, 2); range.setEnd(another.firstChild!, 2)
  selection.removeAllRanges(); selection.addRange(range)
  assert.equal(selectedSearchText(row, selection), null)
})

test('代码选段可跨 Shadow DOM 定位，折叠原始 Markdown 预览不产生错误偏移', t => {
  const dom = createMarkdownDom()
  t.after(() => dom.close())
  const loader = createSourceLoader({})
  const { selectedSearchText, searchRanges } = loader.load(loader.source('features/sessions/conversation-search-text.ts')) as typeof import('../src/features/sessions/conversation-search-text')
  const row = document.createElement('div')
  row.innerHTML = '<div class="conversation-search-text"><p>之前</p><div id="code"></div></div><div class="user-message-preview">**折叠预览**…</div>'
  document.body.append(row)
  const shadow = row.querySelector('#code')!.attachShadow({ mode: 'open' })
  shadow.innerHTML = '<button>复制代码</button><pre>const 中文 = 1;</pre>'
  const node = shadow.querySelector('pre')!.firstChild!
  const range = document.createRange()
  range.setStart(node, 6); range.setEnd(node, 8)
  const selection = { isCollapsed: false, rangeCount: 1, getRangeAt: () => range } as unknown as Selection
  assert.deepEqual(selectedSearchText(row, selection), { text: '中文', start: 9, end: 11 })
  assert.equal(searchRanges(row, { query: '中文', start: 9, end: 11 })[0].toString(), '中文')
  const preview = row.querySelector('.user-message-preview')!.firstChild!
  range.setStart(preview, 0); range.setEnd(preview, 4)
  assert.equal(selectedSearchText(row, selection), null)
})

test('整条引用只取正文快照，查看原文按稳定编号，返回保留视口偏移', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const requests: unknown[][] = []
  const state = { revealMessage: (...args: unknown[]) => requests.push(args) }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    './store': { useSessions: (select: (value: typeof state) => unknown) => select(state) },
    '@monkeyai/ui/components/button': { Button: 'button' },
  })
  const { messageQuote, useQuoteNavigation, MessageQuoteCard } = loader.load(loader.source('features/sessions/MessageQuote.tsx')) as typeof import('../src/features/sessions/MessageQuote')
  const quote = messageQuote('s', { id: 'source', role: 'assistant', at: 1000, parts: [
    { type: 'thought', text: '思考' }, { type: 'tool_call', toolCallId: 'x' },
    { type: 'text', text: '正文' }, { type: 'file', name: '资料.txt', uri: 'file:///w/资料.txt' },
  ] })!
  assert.deepEqual(quote, { sessionId: 's', messageId: 'source', role: 'assistant', at: 1000, text: '正文' })
  const host = document.createElement('div')
  host.innerHTML = '<div class="chat-scroll"><div data-message-id="reading">正在读的消息</div></div>'
  document.body.append(host)
  const scroller = host.querySelector('.chat-scroll')!
  const row = host.querySelector('[data-message-id]')!
  scroller.getBoundingClientRect = () => ({ top: 100, bottom: 600 } as DOMRect)
  row.getBoundingClientRect = () => ({ top: 63, bottom: 200 } as DOMRect)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  let viewSource!: (quote: MessageQuote) => void
  const ref = { current: host }
  function Harness() {
    const nav = useQuoteNavigation('s', ref)
    viewSource = nav.viewSource
    return React.createElement(React.Fragment, null, nav.returnControl, React.createElement(MessageQuoteCard, { quote, onViewSource: nav.viewSource }))
  }
  await React.act(async () => root.render(React.createElement(Harness)))
  await React.act(async () => viewSource(quote))
  assert.equal(requests[0][1], 'source')
  assert.equal((requests[0][3] as { byId: boolean }).byId, true)
  const back = container.querySelector('button.message-quote-return') as HTMLButtonElement
  await React.act(async () => back.click())
  assert.deepEqual(requests.at(-1), ['s', 'reading', null, { byId: true, offset: -37 }])
  assert.ok(container.textContent?.includes('正文'))
  assert.equal(container.textContent?.includes('思考'), false)
})
