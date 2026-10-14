import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

function createWhiteboardDom() {
  const dom = createMarkdownDom()
  // JSDOM has no range layout; ProseMirror uses it when revealing the caret.
  Object.defineProperty(window.Range.prototype, 'getClientRects', { value: () => [] })
  Object.defineProperty(window.Range.prototype, 'getBoundingClientRect', { value: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }) })
  return dom
}

const note = { id: 'text-1', type: 'text', title: '猫咪侦探', x: 0, y: 0, width: 280, height: 180, zIndex: 0, content: '## 故事方案\n\n猫咪发现**脚印**。\n\n- 雨夜\n- 失踪的鱼', contentFormat: 'markdown', textRole: 'outline', fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0 }

test('whiteboard previews rich text and editor saves Markdown before preparing the next stage', async t => {
  const dom = createWhiteboardDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({ '@hugeicons/core-free-icons': {}, '@hugeicons/react': { HugeiconsIcon: () => null } })
  const { TextNodeCard, TextWhiteboardEditor } = loader.load(loader.source('features/design-canvas/TextWhiteboard.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    // useEditor defers destruction to survive React StrictMode remounts.
    await new Promise(resolve => setTimeout(resolve, 10))
    dom.close()
  })
  await React.act(async () => root.render(React.createElement(TextNodeCard, { node: note, onEdit() {} })))
  await dom.settle()
  assert.equal(container.querySelector('h2')?.textContent, '故事方案')
  assert.equal(container.querySelector('strong')?.textContent, '脚印')
  assert.equal(container.querySelectorAll('li').length, 2)
  assert.doesNotMatch(container.textContent ?? '', /双击编辑/)
  assert.equal(container.querySelector('.text-whiteboard-card-footer'), null)
  const saved: string[] = [], steps: string[] = []
  let closed = 0
  await React.act(async () => root.render(React.createElement(TextWhiteboardEditor, { node: note, onClose: () => closed++, onSave: async (content: string) => { saved.push(content); steps.push('save') }, onWorkflow: (action: string) => steps.push(action) })))
  await dom.settle()
  assert.match(document.querySelector('footer')?.textContent ?? '', /文稿已保存/)
  assert.doesNotMatch(document.querySelector('footer')?.textContent ?? '', /未保存修改/, '编辑器初始化和只读切换不应被算作修改')
  const body = document.querySelector('[aria-label="白板正文"]') as HTMLElement
  assert.ok(body)
  assert.ok(document.querySelector('[aria-label="富文本格式"]'))
  // A real ProseMirror transaction exercises the same rich-text persistence as typing.
  const editor = (body as any).editor
  assert.ok(editor)
  await React.act(async () => editor.commands.insertContent(' 新线索'))
  const exit = document.querySelector('[aria-label="关闭白板"]') as HTMLButtonElement
  assert.equal(exit.title, '退出编辑')
  await React.act(async () => exit.click())
  await dom.settle()
  let confirmation = document.querySelector('[role="alertdialog"]')!
  assert.ok(confirmation.closest('.text-whiteboard-backdrop'), '确认框位于白板浮层内，不会被遮挡')
  assert.match(confirmation.textContent ?? '', /放弃未保存的修改？/)
  assert.equal(closed, 0, '退出编辑仍需确认放弃未保存修改')
  const cancel = [...confirmation.querySelectorAll('button')].find(button => button.textContent === '继续编辑')!
  await React.act(async () => cancel.click())
  await dom.settle()
  assert.equal(closed, 0)
  assert.equal(document.querySelector('[aria-label="编辑文本白板"]')?.hasAttribute('inert'), false)
  assert.match(body.textContent ?? '', /新线索/)
  await React.act(async () => exit.click())
  await dom.settle()
  confirmation = document.querySelector('[role="alertdialog"]')!
  await React.act(async () => exit.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await dom.settle()
  assert.equal(closed, 0, 'Escape 只关闭确认框，不退出编辑器')
  assert.equal(document.querySelector('[aria-label="编辑文本白板"]')?.hasAttribute('inert'), false)
  const next = [...document.querySelectorAll('button')].find(button => button.textContent === '确认方案，写剧本')!
  await React.act(async () => next.click())
  assert.equal(closed, 1)
  assert.equal(saved.length, 1)
  assert.match(saved[0]!, /新线索/)
  assert.match(saved[0]!, /\*\*脚印\*\*/)
  assert.deepEqual(steps, ['save', 'script'])
})

test('whiteboard handles empty notes, legacy plain text, unsafe markup, history and concurrent updates', async t => {
  const dom = createWhiteboardDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({ '@hugeicons/core-free-icons': {}, '@hugeicons/react': { HugeiconsIcon: () => null } })
  const { TextNodeCard, TextWhiteboardEditor } = loader.load(loader.source('features/design-canvas/TextWhiteboard.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    // useEditor defers destruction to survive React StrictMode remounts.
    await new Promise(resolve => setTimeout(resolve, 10))
    dom.close()
  })
  let edits = 0, plans = 0
  await React.act(async () => root.render(React.createElement(TextNodeCard, { node: { ...note, content: '' }, onEdit: () => edits++, onPlan: () => plans++ })))
  await dom.settle()
  await React.act(async () => { (container.querySelector('button') as HTMLButtonElement).click(); (container.querySelectorAll('button')[1] as HTMLButtonElement).click() })
  assert.equal(edits, 1); assert.equal(plans, 1)
  assert.equal(container.querySelectorAll('.text-whiteboard-empty-actions button svg[aria-hidden="true"]').length, 2)
  assert.ok(container.querySelector('.text-whiteboard-empty-actions button.is-primary'))
  await React.act(async () => root.render(React.createElement(TextNodeCard, { node: { ...note, contentFormat: undefined, content: '**不是加粗**\n<script>alert(1)</script>' }, onEdit() {} })))
  await dom.settle()
  assert.match(container.textContent!, /\*\*不是加粗\*\*/)
  assert.equal(container.querySelector('script'), null)
  await React.act(async () => root.render(React.createElement(TextNodeCard, { node: { ...note, content: '<img src=x onerror="alert(1)"><script>alert(1)</script>\n\n[恶意](javascript:alert(1))' }, onEdit() {} })))
  await dom.settle()
  assert.equal(container.querySelector('script, img, a[href^="javascript:"]'), null)
  const saved: string[] = []
  let closed = 0
  const props = { node: { ...note, versions: [{ content: '**旧稿**', contentFormat: 'markdown', createdAt: 10 }] }, onClose() { closed++ }, onSave: async (value: string) => { saved.push(value) } }
  await React.act(async () => root.render(React.createElement(TextWhiteboardEditor, props)))
  await dom.settle()
  const history = document.querySelector('[aria-label="恢复历史文稿"]') as HTMLButtonElement
  assert.equal(history.tagName, 'BUTTON', '历史入口不再使用原生下拉框')
  assert.equal(history.querySelectorAll('svg').length, 2)
  await React.act(async () => history.click())
  await dom.settle()
  let menu = document.querySelector('[role="menu"][aria-label="历史文稿版本"]')!
  await React.act(async () => menu.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await dom.settle()
  assert.equal(history.getAttribute('aria-expanded'), 'false', 'Escape 关闭版本菜单')
  assert.equal(closed, 0, '关闭版本菜单不会同时退出白板')
  await React.act(async () => history.click())
  await dom.settle()
  menu = document.querySelector('[role="menu"][aria-label="历史文稿版本"]')!
  assert.ok(menu.closest('.text-whiteboard-backdrop'), '菜单位于白板浮层内，避免被高层级遮罩盖住')
  assert.match(menu.textContent ?? '', /选择后恢复为草稿/)
  const version = menu.querySelector('[role="menuitem"]') as HTMLElement
  assert.equal(version.querySelector('span')?.textContent, '版本 1')
  assert.ok(version.querySelector('time[datetime]'))
  await React.act(async () => version.click())
  await dom.settle()
  assert.equal(document.querySelector('[aria-label="白板正文"] strong')?.textContent, '旧稿')
  assert.equal(saved.length, 0, '历史版本先作为草稿预览，不直接覆盖')
  await React.act(async () => (document.querySelector('[aria-label="关闭白板"]') as HTMLButtonElement).click())
  await dom.settle()
  const confirmation = document.querySelector('[role="alertdialog"]')!
  assert.match(confirmation.textContent ?? '', /历史版本不会被删除/)
  const discard = [...confirmation.querySelectorAll('button')].find(button => button.textContent === '放弃修改')!
  await React.act(async () => discard.click())
  assert.equal(closed, 1, '确认放弃后退出，不保存历史草稿')
  assert.equal(saved.length, 0)
  await React.act(async () => root.render(React.createElement(TextWhiteboardEditor, { ...props, node: { ...props.node, content: 'Agent 新稿' } })))
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? '', /文稿已在其他地方更新/)
  const save = [...document.querySelectorAll('button')].find(button => button.textContent === '保存')!
  assert.equal(save.disabled, true)
  await React.act(async () => root.render(React.createElement(TextWhiteboardEditor, { ...props, disabled: true })))
  assert.equal(history.disabled, true, '锁定时禁止恢复历史版本')
})
