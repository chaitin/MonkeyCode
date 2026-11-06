/**
 * [INPUT]: 依赖真实 UserMessageBubble、共享 Collapsible 与 Button，以及隔离 DOM。
 * [OUTPUT]: 验证预览阈值、换行与缩进保留、Unicode 截断、展开收起和原文节点恢复。
 * [POS]: 用户长消息折叠的交互回归；实际排版与键盘操作另用浏览器核对。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

test('user message previews preserve whitespace and restore full content through the shared collapsible', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  let beforeToggle = 0
  let restored = 0
  window.HTMLElement.prototype.scrollIntoView = () => { restored++ }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => React.createElement('svg', { 'aria-hidden': true }) },
    '@hugeicons/core-free-icons': {},
  })
  const { UserMessageBubble } = loader.load(loader.source('features/sessions/UserMessageBubble.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const show = (text: string, key = 'first') => React.act(async () => root.render(React.createElement(UserMessageBubble, {
    key, text, markdown: true, onBeforeToggle: () => { beforeToggle++ },
  }, React.createElement('strong', null, text), React.createElement('button', { 'data-mention': 'src/app.ts' }, '@src/app.ts'))))
  const button = () => container.querySelector<HTMLButtonElement>('.user-message-toggle')!
  const viewport = () => container.querySelector<HTMLElement>('.user-message-viewport')!

  await show('简短消息')
  assert.equal(button(), null, '短消息保持原有正文节点')
  assert.equal(viewport().querySelector('strong')?.textContent, '简短消息')
  await show('😀'.repeat(180))
  assert.equal(button(), null, '阈值按 Unicode 码点计数，不按 UTF-16 长度计数')

  const source = '😀'.repeat(181) + '\n\n完整原文'
  await show(source)
  assert.equal(viewport().textContent, '😀'.repeat(180) + '…', '截断不拆开代理对')
  assert.equal(viewport().querySelector('[data-mention]'), null, '折叠摘要不留下不可见的交互节点')
  assert.equal(button().textContent, 'session.expandMessage')
  assert.equal(button().getAttribute('aria-expanded'), 'false')
  assert.equal(button().getAttribute('aria-controls'), viewport().id)
  await React.act(async () => button().click())
  assert.equal(beforeToggle, 1, '展开先解除贴底')
  assert.equal(button().getAttribute('aria-expanded'), 'true')
  assert.equal(button().textContent, 'session.collapseMessage')
  assert.equal(viewport().querySelector('strong')?.textContent, source, '展开恢复完整原文与排版节点')
  assert.ok(viewport().querySelector('[data-mention]'))
  await show(source)
  assert.equal(button().getAttribute('aria-expanded'), 'true', '父组件重绘保留展开状态')
  await React.act(async () => button().click())
  assert.equal(beforeToggle, 2)
  assert.equal(restored, 1, '收起后将气泡留在可视区域')
  assert.equal(button().getAttribute('aria-expanded'), 'false')
  assert.equal(viewport().textContent, '😀'.repeat(180) + '…')
  await React.act(async () => button().click())
  await show(source, 'next')
  assert.equal(button().getAttribute('aria-expanded'), 'false', '另一条消息默认折叠')

  await show('1\n2\n3\n4\n5\n6', 'six-lines')
  assert.equal(button(), null, '六行短正文无需折叠')
  await show('  第一段\n\n第二段\n\t  保留缩进\n' + '后续正文'.repeat(50), 'paragraphs')
  assert.ok(viewport().textContent?.startsWith('  第一段\n\n第二段\n\t  保留缩进\n'), '预览保留段落、首行空格与制表符')
  await show('1\r\n\r\n\r\n\r\n\r\n\r\n2', 'blank-lines')
  assert.equal(viewport().textContent, '1\r\n\r\n\r\n\r\n\r\n\r\n2…', '预览保留原始空行，由样式限制显示行数')
  await React.act(async () => button().click())
  assert.equal(viewport().querySelector('strong')?.textContent, '1\r\n\r\n\r\n\r\n\r\n\r\n2', '展开保留原始空行')
  await show('1\n\n\n\n\n\n\n', 'trailing-lines')
  assert.equal(viewport().textContent, '1\n\n\n\n\n\n\n…', '预览不删除末尾空行')
})
