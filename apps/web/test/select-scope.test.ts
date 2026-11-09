/**
 * [INPUT]: 依赖全选区域判断与 JSDOM。
 * [OUTPUT]: 验证点进预览后再全选不会带上对话或输入框；正在编辑的输入框仍只全选自己。
 * [POS]: select-scope 的回归；真实浏览器全选见 text-selection.browser.mjs。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { activeSelectRegion, applySelectScope, confineDocumentSelection, selectionRegion } from '../src/shared/select-scope.ts'

const { JSDOM } = createRequire(import.meta.url)('jsdom')

function page() {
  const dom = new JSDOM(`<!doctype html><body>
    <section class="chat-page"><p class="select-text">对话正文</p><div class="conversation-composer"><textarea class="composer-input">输入框里的字</textarea></div><button type="button">发送</button></section>
    <aside class="workspace-panel"><div class="workspace-terminal"><span class="select-text">终端说明</span></div><pre class="select-text">预览正文</pre></aside>
    <div class="session-workspace-tools"><aside class="workspace-panel"><p class="select-text">画布旁的预览</p></aside><p class="select-text">画布说明</p></div>
    <div role="dialog"><p class="select-text">弹窗正文</p></div>
  </body>`, { pretendToBeVisual: true })
  return dom.window.document
}

test('点击落在最内层区域，区域外的点击不改变上次范围', () => {
  const doc = page()
  assert.equal(selectionRegion(doc.querySelector('.workspace-terminal .select-text'))?.className, 'workspace-terminal')
  assert.equal(selectionRegion(doc.querySelector('.session-workspace-tools .workspace-panel .select-text'))?.className, 'workspace-panel')
  assert.equal(selectionRegion(doc.querySelector('[role="dialog"] .select-text'))?.getAttribute('role'), 'dialog')
  assert.equal(selectionRegion(doc.querySelector('button')), doc.querySelector('.chat-page'))
  assert.equal(selectionRegion(doc.querySelector('textarea'))?.className, 'conversation-composer')
  applySelectScope(doc, selectionRegion(doc.querySelector('.workspace-panel pre')))
  assert.equal(activeSelectRegion(doc), doc.querySelector('aside.workspace-panel'))
  applySelectScope(doc, selectionRegion(doc.body))
  assert.equal(activeSelectRegion(doc), doc.querySelector('aside.workspace-panel'), '点在区域外不改范围')
})

test('全选跨出区域时收回到点进的那一块，输入框里的选区不动', () => {
  const doc = page()
  const preview = doc.querySelector('aside.workspace-panel')!
  applySelectScope(doc, preview)
  const selection = doc.defaultView!.getSelection()!
  const range = doc.createRange()
  range.setStart(doc.querySelector('.chat-page .select-text')!.firstChild!, 0)
  range.setEnd(doc.querySelector('[role="dialog"] .select-text')!.firstChild!, 2)
  selection.removeAllRanges()
  selection.addRange(range)
  confineDocumentSelection(doc)
  assert.equal(selection.toString().includes('对话正文'), false)
  assert.match(selection.toString(), /预览正文/)
  assert.equal(selection.toString().includes('画布说明'), false)
  const partial = doc.createRange()
  const previewText = doc.querySelector('.workspace-panel pre')!.firstChild!
  partial.setStart(previewText, 0)
  partial.setEnd(previewText, 2)
  selection.removeAllRanges()
  selection.addRange(partial)
  confineDocumentSelection(doc)
  assert.equal(selection.anchorNode, previewText, '从预览起笔的拖选不被收成整段全选')

  const field = doc.querySelector('textarea') as HTMLTextAreaElement
  field.setSelectionRange(0, field.value.length)
  confineDocumentSelection(doc)
  assert.equal(field.selectionStart, field.selectionEnd, '点进预览后全选不能留下输入框选区')

  field.focus()
  field.setSelectionRange(0, field.value.length)
  confineDocumentSelection(doc)
  assert.equal(field.selectionStart, 0)
  assert.equal(field.selectionEnd, field.value.length, '正在编辑的输入框仍全选自己的内容')
})
