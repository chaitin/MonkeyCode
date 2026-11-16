/**
 * [INPUT]: 依赖全选区域判断与 JSDOM。
 * [OUTPUT]: 验证点击或无鼠标聚焦后文件正文、对话历史与输入独立，快捷键和菜单跟随当前区域，选区检查按帧合并；正在编辑的输入框仍只全选自己。
 * [POS]: select-scope 的回归；真实浏览器全选见 select-scope.browser.mjs。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { activeSelectRegion, applySelectScope, confineDocumentSelection, installSelectScope, selectionRegion } from '../src/shared/select-scope.ts'

const { JSDOM } = createRequire(import.meta.url)('jsdom')

test('文件正文全选不包含同面板搜索框，输入和已处理的快捷键保持原行为', () => {
  const doc = page()
  const preview = doc.querySelector('aside.workspace-panel')!
  preview.innerHTML = '<input placeholder="搜索文件"><div class="file-panel-body"><pre class="select-text">bin/\n.DS_Store</pre></div>'
  const body = preview.querySelector('.file-panel-body')!
  assert.equal(selectionRegion(body.querySelector('pre')), body)
  const dispose = installSelectScope(doc)
  applySelectScope(doc, body)
  const key = (options: KeyboardEventInit = {}) => new doc.defaultView!.KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true, ...options })
  const selectAll = key()
  body.dispatchEvent(selectAll)
  assert.equal(selectAll.defaultPrevented, true, '阻止浏览器先执行整页全选')
  assert.equal(doc.getSelection()!.toString(), 'bin/\n.DS_Store')
  for (const options of [{ metaKey: false, ctrlKey: true }, { key: 'A' }]) {
    doc.getSelection()!.removeAllRanges()
    body.dispatchEvent(key(options))
    assert.equal(doc.getSelection()!.toString(), 'bin/\n.DS_Store')
  }
  for (const options of [{ shiftKey: true }, { altKey: true }, { isComposing: true }, { key: 'c' }]) {
    const event = key(options)
    body.dispatchEvent(event)
    assert.equal(event.defaultPrevented, false, '不接管其他按键和输入法')
  }
  const handled = key()
  handled.preventDefault()
  doc.getSelection()!.removeAllRanges()
  body.dispatchEvent(handled)
  assert.equal(doc.getSelection()!.rangeCount, 0, '不重复处理已消费的快捷键')
  for (const field of [preview.querySelector('input')!, doc.querySelector('textarea')!]) {
    field.focus()
    const event = key()
    field.dispatchEvent(event)
    assert.equal(event.defaultPrevented, false, '输入框保留原生全选')
  }
  doc.querySelector('textarea')!.blur()
  dispose()
  const afterDispose = key()
  body.dispatchEvent(afterDispose)
  assert.equal(afterDispose.defaultPrevented, false, '卸载清理键盘监听')
})

test('对话历史的快捷键与菜单全选共用正文范围，不带聊天草稿或文件', () => {
  const doc = page()
  const history = doc.querySelector('.chat-scroll')!
  const dispose = installSelectScope(doc)
  applySelectScope(doc, selectionRegion(history.firstChild))
  for (const event of [
    new doc.defaultView!.KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }),
    new doc.defaultView!.Event('monkeyai:select-all', { cancelable: true }),
  ]) {
    if (event.type === 'keydown') history.dispatchEvent(event)
    else doc.dispatchEvent(event)
    assert.equal(event.defaultPrevented, true)
    assert.equal(doc.getSelection()!.toString(), '对话正文')
  }
  const field = doc.querySelector('textarea')!
  field.focus()
  field.select()
  const menu = new doc.defaultView!.Event('monkeyai:select-all', { cancelable: true })
  doc.dispatchEvent(menu)
  assert.equal(menu.defaultPrevented, false, '正在编辑时让菜单执行输入框原生全选')
  assert.equal(field.selectionEnd, field.value.length)
  field.blur()
  applySelectScope(doc, doc.querySelector('.workspace-terminal'))
  const terminal = new doc.defaultView!.Event('monkeyai:select-all', { cancelable: true })
  doc.dispatchEvent(terminal)
  assert.equal(terminal.defaultPrevented, false, '终端不改用正文选区')
  dispose()
  applySelectScope(doc, history)
  const afterDispose = new doc.defaultView!.Event('monkeyai:select-all', { cancelable: true })
  doc.dispatchEvent(afterDispose)
  assert.equal(afterDispose.defaultPrevented, false)
})

test('无鼠标聚焦正文后，菜单与快捷键跟随新区域，卸载清理焦点监听', () => {
  const doc = page()
  const preview = doc.querySelector('aside.workspace-panel')!
  preview.innerHTML = '<div class="file-panel-body"><div class="file-source-scroll" tabindex="0"><pre>文件正文</pre></div></div>'
  const body = preview.querySelector('.file-panel-body')!
  const scroll = preview.querySelector('.file-source-scroll') as HTMLElement
  const history = doc.querySelector('.chat-scroll')!
  const dispose = installSelectScope(doc)
  try {
    for (const type of ['monkeyai:select-all', 'keydown']) {
      scroll.blur()
      applySelectScope(doc, history)
      scroll.focus()
      const event = type === 'keydown'
        ? new doc.defaultView!.KeyboardEvent(type, { key: 'a', metaKey: true, bubbles: true, cancelable: true })
        : new doc.defaultView!.Event(type, { cancelable: true })
      if (type === 'keydown') scroll.dispatchEvent(event)
      else doc.dispatchEvent(event)
      assert.equal(event.defaultPrevented, true)
      assert.equal(doc.getSelection()!.toString(), '文件正文', '全选新聚焦的正文，不沿用上次点击的对话')
      assert.equal(activeSelectRegion(doc), body)
    }
    const outside = doc.createElement('button')
    doc.body.append(outside)
    outside.focus()
    assert.equal(activeSelectRegion(doc), body, '区域外的菜单或按钮聚焦不覆盖正文范围')
    const field = doc.querySelector('textarea')!
    field.focus()
    const menu = new doc.defaultView!.Event('monkeyai:select-all', { cancelable: true })
    doc.dispatchEvent(menu)
    assert.equal(menu.defaultPrevented, false, '回到输入框后仍交还原生全选')
  } finally {
    dispose()
  }
  applySelectScope(doc, history)
  scroll.focus()
  assert.equal(activeSelectRegion(doc), history, '卸载后不再跟随焦点')
})

test('选区变化同一帧只检查一次，卸载取消尚未执行的检查', () => {
  const doc = page()
  const callbacks = new Map<number, FrameRequestCallback>()
  let next = 0
  doc.defaultView!.requestAnimationFrame = (callback: FrameRequestCallback) => { callbacks.set(++next, callback); return next }
  doc.defaultView!.cancelAnimationFrame = (id: number) => { callbacks.delete(id) }
  const dispose = installSelectScope(doc)
  for (let i = 0; i < 3; i++) doc.dispatchEvent(new doc.defaultView!.Event('selectionchange'))
  assert.equal(callbacks.size, 1)
  dispose()
  assert.equal(callbacks.size, 0)
})

function page() {
  const dom = new JSDOM(`<!doctype html><body>
    <section class="chat-page"><div class="chat-scroll"><p class="select-text">对话正文</p></div><div class="conversation-composer"><textarea class="composer-input">输入框里的字</textarea></div><button type="button">发送</button></section>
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
  assert.equal(selectionRegion(doc.querySelector('button')), doc.querySelector('.chat-scroll'))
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
