/**
 * [INPUT]: 真实正文节点映射、选区工具条、分片布局和误含整行空白的范围外框。
 * [OUTPUT]: 验证短列表、行内格式、换行、反向选择、窄屏和顶部翻转；正文控件不参与定位。
 * [POS]: 文字几何的独立回归，既有选区与工具条测试保持不变。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import type { StoredMessage } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const rect = (left: number, top: number, width: number, height = 20) => ({ left, right: left + width, top, bottom: top + height, width, height }) as DOMRect

for (const scenario of [
  { name: '短列表跨段不按整行空白居中', width: 1080, top: 118 },
  { name: '窄屏短列表仍贴近文字', width: 390, top: 118 },
  { name: '反向选择保留相同文字锚点', width: 1080, top: 118, reverse: true },
  { name: '顶部不足时在选中文字下方翻转', width: 390, top: 12 },
  { name: '单个文本节点换行时合并实际文字片段', width: 390, top: 118, wrap: true },
]) {
  test(scenario.name, async t => {
    const dom = createMarkdownDom()
    const { createRoot } = await import('react-dom/client')
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: scenario.width })
    const measure = window.HTMLElement.prototype.getBoundingClientRect
    window.HTMLElement.prototype.getBoundingClientRect = function () {
      return this.classList.contains('message-quote-selection') ? rect(0, 0, 200, 36) : measure.call(this)
    }
    const host = document.createElement('div')
    host.innerHTML = '<div data-message-id="source"><div class="conversation-search-text"><ul><li>清新绿色视觉，内嵌原创矢量插画。</li><li><strong>三日白昼</strong>按钮切换，支持键盘操作。<button>不要计入</button><span data-search-ignore="">浮层内容</span></li><li>包含嘉宾介绍、报名说明和可展开问答。</li></ul></div></div>'
    const items = host.querySelectorAll('li')
    const first = items[0].firstChild!, bold = items[1].querySelector('strong')!.firstChild!
    const tail = bold.parentNode!.nextSibling!, last = items[2].firstChild!
    const geometries = new Map<Node, DOMRect[]>([
      [first, [rect(136, scenario.top, 212)]],
      [bold, [rect(88, scenario.top + 30, 64)]],
      [tail, scenario.wrap ? [rect(152, scenario.top + 30, 140), rect(88, scenario.top + 50, 80)] : [rect(152, scenario.top + 30, 196)]],
      [last, [rect(88, scenario.top + (scenario.wrap ? 80 : 60), 96)]],
    ])
    window.Range.prototype.getClientRects = function () {
      assert.equal(this.startContainer, this.endContainer, '不得测量包含块级空白的跨节点范围')
      assert.ok(geometries.has(this.startContainer), '控件及忽略节点不参与文字定位')
      if (this.startContainer === first) assert.equal(this.startOffset, 3)
      if (this.endContainer === last) assert.equal(this.endOffset, 6)
      return geometries.get(this.startContainer)! as unknown as DOMRectList
    }
    const mount = document.createElement('div')
    document.body.append(host, mount)
    const range = document.createRange()
    range.setStart(first, 3); range.setEnd(last, 6)
    range.getBoundingClientRect = () => rect(88, scenario.top, 960, 80)
    const loader = createSourceLoader({ 'react-i18next': fakeTranslation(), './store': {}, '@monkeyai/ui/components/button': { Button: 'button' } })
    const { QuoteSelectionToolbar } = loader.load(loader.source('features/sessions/MessageQuote.tsx')) as typeof import('../src/features/sessions/MessageQuote')
    const message: StoredMessage = { id: 'source', role: 'assistant', at: 1000, parts: [{ type: 'text', text: host.textContent! }] }
    const root = createRoot(mount)
    t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
    await React.act(async () => root.render(React.createElement(QuoteSelectionToolbar, { container: { current: host }, sessionId: 's', messages: [message], onQuote() {} })))
    const selection = window.getSelection()!
    await React.act(async () => {
      if (scenario.reverse) selection.setBaseAndExtent(last, 6, first, 3)
      else selection.addRange(range)
      assert.equal(selection.isCollapsed, false)
      document.dispatchEvent(new window.Event('selectionchange'))
    })
    const toolbar = document.querySelector<HTMLElement>('.message-quote-selection')!
    assert.ok(toolbar)
    assert.equal(toolbar.style.left, '118px')
    assert.equal(toolbar.style.top, scenario.top === 12 ? '100px' : '74px')
  })
}

test('Shadow DOM 代码选段仍按该文字节点测量', t => {
  const dom = createMarkdownDom()
  t.after(() => dom.close())
  const row = document.createElement('div')
  row.innerHTML = '<div class="conversation-search-text"><p>之前</p><div id="code"></div></div>'
  document.body.append(row)
  const shadow = row.querySelector('#code')!.attachShadow({ mode: 'open' })
  shadow.innerHTML = '<button>复制代码</button><pre>const 中文 = 1;</pre>'
  const text = shadow.querySelector('pre')!.firstChild!
  const range = document.createRange()
  range.setStart(text, 6); range.setEnd(text, 8)
  const selection = { isCollapsed: false, rangeCount: 1, getRangeAt: () => range } as unknown as Selection
  const loader = createSourceLoader({})
  const { selectedSearchText, selectedSearchRects } = loader.load(loader.source('features/sessions/conversation-search-text.ts')) as typeof import('../src/features/sessions/conversation-search-text')
  const expected = rect(140, 120, 32)
  window.Range.prototype.getClientRects = function () {
    assert.equal(this.startContainer, text)
    assert.equal(this.endContainer, text)
    assert.equal(this.startOffset, 6)
    assert.equal(this.endOffset, 8)
    return [expected] as unknown as DOMRectList
  }
  assert.deepEqual(selectedSearchRects(row, selectedSearchText(row, selection)!), [expected])
})
