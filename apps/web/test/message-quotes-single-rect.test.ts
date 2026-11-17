/**
 * [INPUT]: 原生 DOMRect 的单行选中文字、真实选区工具条和可控尺寸。
 * [OUTPUT]: 验证只有一个文字矩形时仍贴近选区，不因原型坐标丢失而停在左上角。
 * [POS]: 单行选段定位的独立回归，不修改既有夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { StoredMessage } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('单行选段的 DOMRect 原型坐标不丢失，工具条不留在左上角', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1080 })
  const bounds = new window.DOMRect(540, 300, 128, 24)
  window.Range.prototype.getClientRects = () => [bounds] as unknown as DOMRectList
  const measure = window.HTMLElement.prototype.getBoundingClientRect
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    return this.classList.contains('message-quote-selection') ? new window.DOMRect(0, 0, 176, 36) : measure.call(this)
  }
  const host = document.createElement('div')
  host.innerHTML = '<div data-message-id="source"><p class="conversation-search-text">前文 按两页设置分页： 后文</p></div>'
  const mount = document.createElement('div')
  document.body.append(host, mount)
  const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), './store': {}, '@monkeyai/ui/components/button': { Button: 'button' } })
  const { QuoteSelectionToolbar } = loader.load(loader.source('features/sessions/MessageQuote.tsx')) as typeof import('../src/features/sessions/MessageQuote')
  const message: StoredMessage = { id: 'source', role: 'assistant', at: 1000, parts: [{ type: 'text', text: host.textContent! }] }
  const root = createRoot(mount)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(QuoteSelectionToolbar, { container: { current: host }, sessionId: 's', messages: [message], onQuote() {} })))
  const range = document.createRange()
  range.setStart(host.querySelector('p')!.firstChild!, 3)
  range.setEnd(host.querySelector('p')!.firstChild!, 3 + '按两页设置分页：'.length)
  await React.act(async () => {
    window.getSelection()!.addRange(range)
    document.dispatchEvent(new window.Event('selectionchange'))
  })
  const toolbar = document.querySelector<HTMLElement>('.message-quote-selection')!
  assert.ok(toolbar)
  assert.equal(toolbar.style.left, '516px')
  assert.equal(toolbar.style.top, '256px')
})
