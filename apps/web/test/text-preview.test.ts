/**
 * [INPUT]: 载入文稿工具栏、Tiptap 只读预览和桌面词表。
 * [OUTPUT]: 验证预览跟随节点更新、隔离快捷键并允许复制。
 * [POS]: 画布文稿的只读边界回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

beforeEach(async () => { await initTestI18n('zh-CN') })

test('text toolbar opens a dedicated preview without changing the edit action', () => {
  const source = readFileSync(new URL('../src/features/design-canvas/DesignCanvas.tsx', import.meta.url), 'utf8')
  assert.match(source, /title=\{t\('whiteboard\.previewHint'\)\} onClick=\{\(\) => setTextPreviewId\(toolbarNode.id\)\}/)
  assert.doesNotMatch(source, /编辑白板/, '工具栏不再放重复的编辑按钮')
  assert.match(source, /else if \(text\) openTextEditor\(text, event\)/, '编辑入口仍留在容器双击上')
  assert.match(source, /select\(sessionId, \[node\.id\], node\.id\); setTextEditingId\(node\.id\)/, '双击打开的还是白板编辑器')
  assert.match(source, /previewText && <TextWhiteboardPreview/)
})

test('来源比对保留快照、空稿和删除的区别，切换语言不会启动制作', async t => {
  const i18n = await initTestI18n('ja-JP', 'ar')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({ '@hugeicons/core-free-icons': {}, '@hugeicons/react': { HugeiconsIcon: () => null } })
  const { ProductionSourceChanges } = loader.load(loader.source('features/design-canvas/ProductionSourceChanges.tsx'))
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  t.after(async () => { await React.act(async () => root.unmount()); await dom.settle(); dom.close() })
  const snapshot = '雨と光 · ضوء'
  const manuscript = { id: 'source', type: 'text', title: 'مستند · 下書き', content: '' }
  const plan = { id: 'plan', type: 'text', production: { kind: 'storyboard', source: { nodeId: manuscript.id, content: snapshot }, jobs: [] } }
  let created = 0
  const render = async (nodes: object[]) => React.act(async () => root.render(React.createElement(ProductionSourceChanges, {
    root: plan, document: { nodes: [plan, ...nodes] }, disabled: false, onCreate: () => { created++ }, onClose() {},
  })))
  await render([manuscript])
  await dom.settle()
  const versions = () => [...document.querySelectorAll('pre')].map(el => el.textContent)
  assert.deepEqual(versions(), [snapshot, ''])
  await React.act(async () => { await i18n.changeLanguage('ar') })
  assert.deepEqual(versions(), [snapshot, ''])
  assert.equal(document.querySelector('h3')?.textContent, manuscript.title)
  await render([])
  assert.deepEqual(versions(), [snapshot, i18n.t('whiteboard.removed')])
  const newPlan = () => [...document.querySelectorAll('button')].find(el => el.textContent === i18n.t('whiteboard.newPlan'))!
  assert.ok(newPlan().disabled)
  await render([{ ...manuscript, content: snapshot }])
  assert.deepEqual(versions(), [])
  assert.ok(document.querySelector('[role="dialog"]')?.textContent?.includes(i18n.t('whiteboard.identical')))
  assert.equal(created, 0)
  await React.act(async () => newPlan().click())
  assert.equal(created, 1)
})

test('text preview is read-only, follows updates, and isolates canvas keyboard events', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({ '@hugeicons/core-free-icons': {}, '@hugeicons/react': { HugeiconsIcon: () => null } })
  const { TextWhiteboardPreview } = loader.load(loader.source('features/design-canvas/TextWhiteboard.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  let closed = 0, canvasKeys = 0
  const onKey = () => canvasKeys++
  window.addEventListener('keydown', onKey)
  t.after(async () => {
    window.removeEventListener('keydown', onKey)
    await React.act(async () => root.unmount())
    await new Promise(resolve => setTimeout(resolve, 10))
    dom.close()
  })
  const note = { id: 'text-1', type: 'text', title: '猫咪侦探', x: 0, y: 0, width: 280, height: 180, zIndex: 0, content: '## 故事方案\n\n猫咪发现**脚印**。\n\n- 雨夜\n- 失踪的鱼', contentFormat: 'markdown', textRole: 'outline', fontFamily: 'Arial', fontSize: 14, fontWeight: 400, color: '#111111', textAlign: 'left', lineHeight: 1.6, letterSpacing: 0 }
  const props = { node: note, onClose: () => closed++ }
  await React.act(async () => root.render(React.createElement(TextWhiteboardPreview, props)))
  await dom.settle()
  const dialog = document.querySelector('[role="dialog"]') as HTMLElement
  assert.ok(dialog.classList.contains('text-whiteboard-dialog'), 'class merging must preserve the shared whiteboard layout')
  assert.ok(dialog.classList.contains('whiteboard-preview'), 'preview styles must not be merged as another text-color utility')
  assert.ok(dialog.querySelector(':scope > .whiteboard-preview-close[aria-label="关闭文本预览"]'), 'close button is anchored to the dialog rather than flowing with its title')
  assert.equal(dialog.querySelector('header button'), null)
  const body = document.querySelector('[aria-label="文本预览正文"]') as HTMLElement
  assert.ok(body)
  assert.equal(body.getAttribute('contenteditable'), 'false')
  assert.equal(body.querySelector('strong')?.textContent, '脚印')
  assert.equal(body.querySelectorAll('li').length, 2)
  assert.equal(document.querySelector('[aria-label="富文本格式"], [aria-label="恢复历史文稿"]'), null)
  assert.match(document.querySelector('footer')?.textContent ?? '', /只读预览/)
  assert.deepEqual([...document.querySelectorAll('[role="dialog"] button')].map(button => button.getAttribute('aria-label')), ['关闭文本预览'])
  await React.act(async () => body.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true })))
  assert.equal(canvasKeys, 0)
  await React.act(async () => root.render(React.createElement(TextWhiteboardPreview, { ...props, node: { ...note, content: '## 新文稿\n\n最新正文' } })))
  await dom.settle()
  assert.match(body.textContent ?? '', /最新正文/)
  await React.act(async () => root.render(React.createElement(TextWhiteboardPreview, { ...props, node: { ...note, content: '' } })))
  await dom.settle()
  assert.match(document.querySelector('[role="dialog"]')?.textContent ?? '', /暂无文本内容/)
  await React.act(async () => body.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(closed, 1, 'Escape closes only the preview')
  await React.act(async () => (document.querySelector('[aria-label="关闭文本预览"]') as HTMLButtonElement).click())
  assert.equal(closed, 2)
})
