/**
 * [INPUT]: 真实选区工具条、隔离 DOM 的原生异步选区事件、指针生命周期与消息更新。
 * [OUTPUT]: 验证拖选中隐藏、松手展示最终选段、重新选择及键盘和工具条动作不回退；隐藏断言只输出存在性而不展开 React DOM。
 * [POS]: 选区完成时机的独立回归，不修改既有测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { MessageQuote, StoredMessage } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('拖选期间隐藏，松手后使用最终选段，消息更新和工具条点击不打断选择', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const message: StoredMessage = { id: 'source', role: 'assistant', at: 1000, parts: [{ type: 'text', text: '前文 只复制这句 后文' }] }
  const quotes: MessageQuote[] = [], copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text) } } })
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), './store': {}, '@monkeyai/ui/components/button': { Button: 'button' } })
  const { QuoteSelectionToolbar } = loader.load(loader.source('features/sessions/MessageQuote.tsx')) as typeof import('../src/features/sessions/MessageQuote')
  const host = document.createElement('div')
  host.innerHTML = '<div data-message-id="source"><p class="conversation-search-text">前文 只复制这句 后文</p></div>'
  const mount = document.createElement('div')
  document.body.append(host, mount)
  const root = createRoot(mount)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const onQuote = (quote: MessageQuote) => { quotes.push(quote) }
  const render = async () => React.act(async () => root.render(React.createElement(QuoteSelectionToolbar, {
    container: { current: host }, sessionId: 's', messages: [{ ...message }], onQuote,
  })))
  const paragraph = host.querySelector('p')!
  const selection = window.getSelection()!
  const pointer = async (type: string, target: EventTarget = paragraph) => React.act(async () => {
    target.dispatchEvent(new window.MouseEvent(type, { button: 0, bubbles: true, cancelable: true }))
  })
  const select = async (start: number, end: number) => React.act(async () => {
    const range = document.createRange()
    range.setStart(paragraph.firstChild!, start)
    range.setEnd(paragraph.firstChild!, end)
    range.getBoundingClientRect = () => ({ left: 200, top: 160, width: 120, bottom: 180 }) as DOMRect
    selection.removeAllRanges()
    selection.addRange(range)
    // 等原生异步事件完成后再模拟下一次指针动作，不重复派发并留下迟到事件。
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  // 只比较是否存在，失败时不展开带 React 内部引用的整个 DOM。
  const toolbar = () => document.querySelector('.message-quote-selection')

  await render()
  await pointer('pointerdown')
  await select(3, 5)
  assert.equal(toolbar() === null, true)
  await select(3, 8)
  assert.equal(toolbar() === null, true)
  await render()
  await select(3, 8)
  assert.equal(toolbar() === null, true, '消息更新不能提前展示工具条')
  await pointer('pointerup', document.body)
  assert.ok(toolbar())
  assert.equal(selection.toString(), '只复制这句')

  const copy = toolbar()!.querySelector('button')!
  await pointer('pointerdown', copy)
  await pointer('pointerup', copy)
  await React.act(async () => copy.click())
  assert.deepEqual(copied, ['只复制这句'])
  assert.ok(toolbar())
  assert.equal(selection.toString(), '只复制这句')

  await pointer('pointerdown')
  assert.equal(toolbar() === null, true, '重新选择时立即收起旧工具条')
  await select(9, 11)
  assert.equal(toolbar() === null, true)
  await pointer('pointerup')
  const add = toolbar()!.querySelector('button:last-child') as HTMLButtonElement
  await pointer('pointerdown', add)
  await pointer('pointerup', add)
  await React.act(async () => add.click())
  assert.equal(quotes[0]?.text, '后文')
  assert.deepEqual(quotes[0]?.selection, { start: 9, end: 11 })
  assert.equal(selection.isCollapsed, true)
  assert.equal(toolbar() === null, true)

  await pointer('pointerdown')
  await select(3, 5)
  await pointer('pointercancel')
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  assert.equal(toolbar() === null, true, '取消后不能被先前排队的选区事件重新唤起')
  await select(3, 8)
  assert.ok(toolbar(), '取消后键盘选区不应被卡在拖选状态')
  await pointer('pointerdown')
  assert.equal(toolbar() === null, true)
  await React.act(async () => window.dispatchEvent(new window.Event('blur')))
  await select(9, 11)
  assert.ok(toolbar(), '失焦后键盘选区仍可显示工具条')
  await pointer('pointerdown')
  await select(3, 3)
  await pointer('pointerup')
  assert.equal(toolbar() === null, true, '没有选中文字时不显示')
})
