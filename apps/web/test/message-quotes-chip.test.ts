/**
 * [INPUT]: 实际引用标签、共享 Popover、隔离 DOM 与长引用快照。
 * [OUTPUT]: 验证默认收起、全文保留、查看来源和移除互不混淆；取消引用清除本段的临时定位提示。
 * [POS]: 输入框紧凑引用的独立回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import type { MessageQuote } from '@monkeyai/protocol'

test('长引用默认只有短标签，展开保留全文，来源和移除不改快照', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const quote: MessageQuote = {
    sessionId: 's', messageId: 'source', role: 'assistant', at: 1000,
    text: '三档难度（简单 / 普通 / 困难） 😀\n\n'.repeat(1200) + '末尾内容必须保留',
  }
  const before = JSON.stringify(quote)
  const sources: MessageQuote[] = []
  let removed = 0
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    './store': { useSessions: { getState: () => ({ views: {} }) } },
  })
  const { MessageQuoteCard } = loader.load(loader.source('features/sessions/MessageQuote.tsx')) as typeof import('../src/features/sessions/MessageQuote')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(MessageQuoteCard, {
    compact: true, quote, onRemove: () => removed++, onViewSource: value => sources.push(value),
  })))
  const trigger = host.querySelector<HTMLButtonElement>('.message-quote-chip-trigger')!
  const label = host.querySelector('.message-quote-chip-label')!
  assert.ok(trigger)
  assert.ok(Array.from(label.textContent!).length <= 101)
  assert.ok(label.textContent!.endsWith('…'))
  assert.equal(host.textContent!.includes('末尾内容必须保留'), false)
  assert.equal(document.querySelector('.message-quote-full-text'), null)
  assert.equal(trigger.getAttribute('title'), null)

  await React.act(async () => trigger.click())
  await dom.settle()
  const content = document.querySelector<HTMLElement>('.message-quote-full-text')!
  assert.ok(content)
  assert.equal(content.textContent, quote.text)
  assert.equal(content.tabIndex, 0)
  assert.equal(removed, 0)
  const source = document.querySelector<HTMLButtonElement>('.message-quote-hover-source')!
  await React.act(async () => source.click())
  await dom.settle()
  assert.deepEqual(sources, [quote])
  assert.equal(JSON.stringify(quote), before)

  const remove = host.querySelector<HTMLButtonElement>('.message-quote-chip-remove')!
  await React.act(async () => remove.click())
  assert.equal(removed, 1)
  assert.equal(sources.length, 1)
  assert.equal(JSON.stringify(quote), before)
})

test('移除引用立即清掉本段定位和待跳转，不误清别的选段或搜索', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const quote: MessageQuote = { sessionId: 's', messageId: 'source', role: 'assistant', at: 1000, text: '选段', selection: { start: 4, end: 6 } }
  const view: Pick<import('../src/features/sessions/types').SessionView, 'searchMatch' | 'scrollTarget'> = {}
  let removed = 0, cleared = 0, scrollCleared = 0
  const state = {
    views: { s: view },
    clearSearchMatch() { cleared++; view.searchMatch = undefined },
    clearScrollTarget() { scrollCleared++; view.scrollTarget = undefined },
  }
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), './store': { useSessions: { getState: () => state } } })
  const { MessageQuoteCard } = loader.load(loader.source('features/sessions/MessageQuote.tsx')) as typeof import('../src/features/sessions/MessageQuote')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(MessageQuoteCard, { compact: true, quote, onRemove: () => removed++ })))
  const button = container.querySelector<HTMLButtonElement>('.message-quote-chip-remove')!
  for (const kind of ['same', 'other', 'search'] as const) {
    view.searchMatch = { messageId: 'source', query: '选段', occurrence: 0, start: kind === 'other' ? 8 : 4, end: kind === 'other' ? 10 : 6, ...(kind === 'search' ? {} : { source: 'quote' as const }) }
    view.scrollTarget = { messageId: 'source', token: 1 }
    await React.act(async () => button.click())
    assert.equal(cleared, 1)
    assert.equal(scrollCleared, 1)
    assert.equal(view.searchMatch === undefined, kind === 'same')
  }
  assert.equal(removed, 3)
})
