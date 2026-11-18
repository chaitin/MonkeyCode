/**
 * [INPUT]: 真实选区、选段工具条、可控布局和剪贴板替身。
 * [OUTPUT]: 验证选区上方居中、窄屏避让、顶部翻转、复制与添加互不混淆。
 * [POS]: 选段工具条的独立交互回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import type { MessageQuote, StoredMessage } from '@monkeyai/protocol'

const message: StoredMessage = { id: 'source', role: 'assistant', at: 1000, parts: [{ type: 'text', text: '前文 只复制这句 后文' }] }

for (const scenario of [
  { name: '在选区上方居中', viewport: 1080, bounds: { left: 300, top: 160, width: 240, bottom: 180 }, expected: { left: '320px', top: '116px' } },
  { name: '窄屏右侧不溢出', viewport: 320, bounds: { left: 270, top: 160, width: 40, bottom: 180 }, expected: { left: '112px', top: '116px' } },
  { name: '顶部空间不足时放到下方', viewport: 390, bounds: { left: 0, top: 12, width: 90, bottom: 32 }, expected: { left: '8px', top: '40px' } },
]) {
  test(scenario.name, async t => {
    const dom = createMarkdownDom()
    const { createRoot } = await import('react-dom/client')
    const quotes: MessageQuote[] = [], copied: string[] = []
    let rejectCopy = false
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: scenario.viewport })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => {
      if (rejectCopy) throw new Error('模拟复制失败')
      copied.push(text)
    } } })
    const measure = window.HTMLElement.prototype.getBoundingClientRect
    window.HTMLElement.prototype.getBoundingClientRect = function () {
      return this.classList.contains('message-quote-selection') ? { width: 200, height: 36 } as DOMRect : measure.call(this)
    }
    const loader = createSourceLoader({
      'react-i18next': fakeTranslation(),
      './store': {},
      '@monkeyai/ui/components/button': { Button: 'button' },
    })
    const { QuoteSelectionToolbar } = loader.load(loader.source('features/sessions/MessageQuote.tsx')) as typeof import('../src/features/sessions/MessageQuote')
    const host = document.createElement('div')
    host.innerHTML = '<div data-message-id="source"><p class="conversation-search-text">前文 只复制这句 后文</p></div>'
    document.body.append(host)
    const mount = document.createElement('div')
    document.body.append(mount)
    const root = createRoot(mount)
    t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
    await React.act(async () => root.render(React.createElement(QuoteSelectionToolbar, {
      container: { current: host }, sessionId: 's', messages: [message], onQuote: quote => quotes.push(quote),
    })))
    const range = document.createRange()
    range.setStart(host.querySelector('p')!.firstChild!, 3)
    range.setEnd(host.querySelector('p')!.firstChild!, 8)
    range.getBoundingClientRect = () => scenario.bounds as DOMRect
    const selection = window.getSelection()!
    selection.addRange(range)
    await React.act(async () => document.dispatchEvent(new window.Event('selectionchange')))
    const toolbar = document.querySelector<HTMLElement>('.message-quote-selection')!
    assert.ok(toolbar)
    assert.equal(toolbar.style.left, scenario.expected.left)
    assert.equal(toolbar.style.top, scenario.expected.top)
    const [copy, add] = toolbar.querySelectorAll('button')
    assert.equal(copy.textContent, 'session.copy')
    assert.equal(add.textContent, 'quote.selection')
    const pointer = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true })
    assert.equal(add.dispatchEvent(pointer), false)
    assert.equal(selection.toString(), '只复制这句')

    rejectCopy = true
    await React.act(async () => copy.click())
    assert.equal(copy.textContent, 'session.copyFailed')
    assert.equal(quotes.length, 0)
    assert.equal(selection.toString(), '只复制这句')
    rejectCopy = false
    await React.act(async () => copy.click())
    assert.deepEqual(copied, ['只复制这句'])
    assert.equal(copy.textContent, 'session.copied')
    assert.equal(quotes.length, 0)

    let finishCopy!: () => void
    navigator.clipboard.writeText = () => new Promise<void>(resolve => { finishCopy = resolve })
    await React.act(async () => copy.click())
    assert.equal(copy.disabled, true)
    await React.act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })))
    assert.equal(document.querySelector('.message-quote-selection'), null)
    await React.act(async () => document.dispatchEvent(new window.Event('selectionchange')))
    await React.act(async () => finishCopy())
    const [nextCopy, nextAdd] = document.querySelector('.message-quote-selection')!.querySelectorAll('button')
    assert.equal(nextCopy.disabled, false)
    await React.act(async () => nextAdd.click())
    assert.equal(quotes.length, 1)
    assert.equal(quotes[0].text, '只复制这句')
    assert.deepEqual(quotes[0].selection, { start: 3, end: 8 })
    assert.equal(selection.isCollapsed, true)
    assert.equal(document.querySelector('.message-quote-selection'), null)
  })
}
