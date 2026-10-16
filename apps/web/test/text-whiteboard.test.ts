import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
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
  await React.act(async () => root.render(React.createElement(TextNodeCard, { node: { ...note, sourceNodeId: 'source', sourceContent: '旧版正文' } })))
  await dom.settle()
  assert.equal(container.querySelector('h2')?.textContent, '故事方案')
  assert.equal(container.querySelector('strong')?.textContent, '脚印')
  assert.equal(container.querySelectorAll('li').length, 2)
  assert.equal(container.querySelector('.text-whiteboard-stale'), null)
  assert.doesNotMatch(container.textContent ?? '', /待同步|上游文稿已修改/)
  assert.doesNotMatch(container.textContent ?? '', /双击编辑/)
  assert.equal(container.querySelector('.text-whiteboard-card-footer'), null)
  const saved: string[] = [], steps: string[] = []
  let closed = 0
  await React.act(async () => root.render(React.createElement(TextWhiteboardEditor, { node: { ...note, sourceNodeId: 'source', sourceContent: '旧版正文' }, onClose: () => closed++, onSave: async (content: string) => { saved.push(content); steps.push('save') }, onWorkflow: (action: string) => steps.push(action) })))
  await dom.settle()
  assert.match(document.querySelector('footer')?.textContent ?? '', /文稿已保存/)
  assert.equal(document.querySelector('.text-whiteboard-notice'), null)
  assert.doesNotMatch(document.querySelector('.text-whiteboard-dialog')?.textContent ?? '', /待同步|上游文稿已修改|旧版文稿/)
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
  await React.act(async () => root.render(React.createElement(TextNodeCard, { node: { ...note, content: '' } })))
  await dom.settle()
  assert.match(container.textContent ?? '', /写下你的想法/)
  assert.equal(container.querySelector('button'), null, '空白卡片只展示文案，不放操作按钮')
  assert.equal(container.querySelector('.text-whiteboard-empty-actions'), null)
  await React.act(async () => root.render(React.createElement(TextNodeCard, { node: { ...note, contentFormat: undefined, content: '**不是加粗**\n<script>alert(1)</script>' } })))
  await dom.settle()
  assert.match(container.textContent!, /\*\*不是加粗\*\*/)
  assert.equal(container.querySelector('script'), null)
  await React.act(async () => root.render(React.createElement(TextNodeCard, { node: { ...note, content: '<img src=x onerror="alert(1)"><script>alert(1)</script>\n\n[恶意](javascript:alert(1))' } })))
  await dom.settle()
  assert.equal(container.querySelector('script, img, a[href^="javascript:"]'), null)
  const saved: string[] = []
  let closed = 0
  const blankVersions = [{ content: '', createdAt: 10 }, { content: ' \n\t ', createdAt: 20 }]
  const props = { node: { ...note, versions: [...blankVersions, { content: '**旧稿**', contentFormat: 'markdown', createdAt: 30 }, { content: '', contentFormat: 'markdown', createdAt: 40 }] }, onClose() { closed++ }, onSave: async (value: string) => { saved.push(value) } }
  await React.act(async () => root.render(React.createElement(TextWhiteboardEditor, { ...props, node: { ...props.node, versions: blankVersions } })))
  await dom.settle()
  assert.equal(Boolean(document.querySelector('[aria-label="恢复历史文稿"]')), false, '仅有初始空白历史时不显示入口')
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
  assert.equal(menu.querySelectorAll('[role="menuitem"]').length, 2, '只隐藏开头的空容器，保留后续主动清空版本')
  const version = menu.querySelector('[role="menuitem"]') as HTMLElement
  assert.equal(version.querySelector('span')?.textContent, '想法 1')
  assert.equal(version.querySelector('time')?.dateTime, new Date(30).toISOString(), '第一条历史从实际文稿开始编号')
  assert.ok(version.querySelector('time[datetime]'))
  await React.act(async () => version.click())
  await dom.settle()
  assert.equal(document.querySelector('[aria-label="白板正文"] strong')?.textContent, '旧稿')
  assert.equal(saved.length, 0, '历史版本先作为草稿预览，不直接覆盖')
  await React.act(async () => history.click())
  await dom.settle()
  const clearedVersion = document.querySelectorAll('[role="menuitem"]')[1] as HTMLElement
  await React.act(async () => clearedVersion.click())
  await dom.settle()
  assert.equal(document.querySelector('[aria-label="白板正文"]')?.textContent?.trim(), '', '实际文稿之后的清空状态仍可恢复')
  assert.equal(props.node.versions.length, 4, '展示过滤不删除已有历史数据')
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

test('whiteboard history labels use each saved type with independent version numbers', async t => {
  const dom = createWhiteboardDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({ '@hugeicons/core-free-icons': {}, '@hugeicons/react': { HugeiconsIcon: () => null } })
  const { TextWhiteboardEditor } = loader.load(loader.source('features/design-canvas/TextWhiteboard.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); await new Promise(resolve => setTimeout(resolve, 10)); dom.close() })
  const versions = [
    { content: '', textRole: 'outline', createdAt: 1 },
    { content: '最初的想法', createdAt: 2 },
    { content: '补充想法', textRole: 'note', createdAt: 3 },
    { content: '故事初稿', textRole: 'outline', createdAt: 4 },
    { content: '剧本初稿', textRole: 'script', createdAt: 5 },
    { content: '故事修订稿', textRole: 'outline', createdAt: 6 },
    { content: '剧本修订稿', textRole: 'script', createdAt: 7 },
    { content: '角色和场景', textRole: 'assets', createdAt: 8 },
    { content: '镜头描述', textRole: 'storyboard', createdAt: 9 },
    { content: '剧本定稿', textRole: 'script', createdAt: 10 },
  ]
  await React.act(async () => root.render(React.createElement(TextWhiteboardEditor, { node: { ...note, textRole: 'storyboard', versions }, onClose() {}, onSave: async () => {} })))
  await dom.settle()
  await React.act(async () => (document.querySelector('[aria-label="恢复历史文稿"]') as HTMLButtonElement).click())
  await dom.settle()
  const items = [...document.querySelectorAll('[role="menuitem"]')]
  assert.deepEqual(items.map(item => item.querySelector('span')?.textContent), ['想法 1', '想法 2', '故事方案 1', '剧本 1', '故事方案 2', '剧本 2', '视觉设定 1', '分镜 1', '剧本 3'])
  assert.deepEqual(items.map(item => item.querySelector('time')?.dateTime), versions.slice(1).map(version => new Date(version.createdAt).toISOString()), '保持原历史顺序和时间，按快照阶段命名而非当前节点')
})

test('whiteboard only warns when the document differs from its saved editor state', async t => {
  const dom = createWhiteboardDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({ '@hugeicons/core-free-icons': {}, '@hugeicons/react': { HugeiconsIcon: () => null } })
  const { TextWhiteboardEditor } = loader.load(loader.source('features/design-canvas/TextWhiteboard.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); await new Promise(resolve => setTimeout(resolve, 10)); dom.close() })
  const drafts = [
    { content: '', contentFormat: 'markdown' },
    { content: '# 标题\r\n\r\n正文 **加粗**\r\n', contentFormat: 'markdown' },
    { content: '| 镜号 | 内容 |\n| --- | --- |\n| 1 | 开场 |', contentFormat: 'markdown' },
    { content: '**字面星号**\n第二行', contentFormat: undefined },
  ]
  for (const [index, draft] of drafts.entries()) {
    let closed = 0, saved = 0
    const node = { ...note, ...draft, id: `dirty-${index}`, versions: [{ ...draft, createdAt: 10 }] }
    await React.act(async () => root.render(React.createElement(TextWhiteboardEditor, { key: node.id, node, onClose: () => closed++, onSave: async () => { saved++ } })))
    await dom.settle()
    const body = document.querySelector('[aria-label="白板正文"]') as any
    const editor = body.editor
    const initial = editor.getJSON()
    const exit = document.querySelector('[aria-label="关闭白板"]') as HTMLButtonElement
    const assertClean = async (reason: string) => {
      assert.doesNotMatch(document.querySelector('footer')?.textContent ?? '', /未保存修改/, reason)
      const before = closed
      await React.act(async () => exit.click())
      await dom.settle()
      assert.equal(Boolean(document.querySelector('[role="alertdialog"]')), false, reason)
      assert.equal(closed, before + 1, '无实际改动直接退出')
      assert.equal(saved, 0, '不为规范化或无效修改生成保存记录')
    }
    await assertClean('仅打开和聚焦不算修改')
    await React.act(async () => {
      editor.setEditable(false, false)
      editor.setEditable(true, false)
      editor.commands.setContent(initial)
    })
    await assertClean('相同文档的替换及只读切换不算修改')
    await React.act(async () => editor.commands.insertContent(' 新增正文'))
    assert.match(document.querySelector('footer')?.textContent ?? '', /未保存修改/, '真实编辑仍受退出保护')
    await React.act(async () => editor.commands.undo())
    assert.deepEqual(editor.getJSON(), initial)
    await assertClean('撤销回原稿应清除未保存状态')
    const history = document.querySelector('[aria-label="恢复历史文稿"]') as HTMLButtonElement | null
    if (history) {
      await React.act(async () => history.click())
      await dom.settle()
      await React.act(async () => (document.querySelector('[role="menuitem"]') as HTMLElement).click())
      await dom.settle()
      await assertClean('恢复与当前稿相同的历史不算修改')
    }
    await React.act(async () => ([...document.querySelectorAll<HTMLButtonElement>('.text-whiteboard-dialog button')].find(button => button.textContent === '保存')!).click())
    assert.equal(saved, 0, '无改动点击保存也不重写正文格式')
  }
})

test('real canvas opens the whiteboard on double click without redundant buttons or leaking text shortcuts', async t => {
  const dom = createWhiteboardDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const operations: any[] = []
  let undos = 0, redos = 0
  let sendWorkflow: ((prompt: string) => Promise<void>) | undefined
  let workflowDisabled = false
  const failures: string[] = []
  const state: any = {
    documents: { s: { nodes: [{ ...note, content: '', sourceNodeId: 'source', sourceContent: '旧版正文' }, { ...note, id: 'source', content: '修改后的正文', hidden: true }] } }, loading: {}, errors: {}, splitting: {}, processing: {}, generating: {}, selected: { s: { nodeIds: [note.id], focusedNodeId: note.id } },
    load: async () => {}, apply: async (_id: string, operation: any) => {
      operations.push(operation)
      if (operation.type === 'node.update') state.documents.s = { ...state.documents.s, nodes: state.documents.s.nodes.map((node: any) => node.id === operation.nodeId ? { ...node, ...operation.patch } : node) }
    },
    select: (_id: string, nodeIds: string[] = [], focusedNodeId?: string) => { state.selected.s = { nodeIds, focusedNodeId } },
    undo: async () => { undos++ }, redo: async () => { redos++ },
  }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'unavailable' }) }) },
    '@/shared/notify-error': { notifyError: (error: Error) => failures.push(error.message) },
    './CanvasNavigation': { CanvasNavigation: () => null }, './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} },
    './ImageTools': { ImagePromptComposer: () => null }, './audio-extraction': { extractAudioFromVideo: async () => {} },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const style = document.createElement('style')
  style.textContent = '.design-canvas-node-content { pointer-events:none; }' + readFileSync(loader.source('features/design-canvas/text-whiteboard.css'), 'utf8')
  document.head.append(style)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); await new Promise(resolve => setTimeout(resolve, 10)); dom.close() })
  const render = async () => {
    state.documents.s = { ...state.documents.s }
    await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', cwd: '/workspace', designPath: '.monkeyai/design/s', onSendTextPrompt: sendWorkflow, textWorkflowDisabled: workflowDisabled })))
    await dom.settle()
  }
  const enter = async (retargeted = false) => {
    const viewport = container.querySelector('.design-canvas-viewport') as HTMLElement
    const [x, y, scale] = (container.querySelector('.design-canvas-world') as HTMLElement).style.transform.match(/-?\d+(?:\.\d+)?/g)!.map(Number)
    const bounds = viewport.getBoundingClientRect()
    await React.act(async () => (retargeted ? viewport : container.querySelector('[data-canvas-node]')!).dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: bounds.left + x! + 10 * scale!, clientY: bounds.top + y! + 10 * scale! })))
    await dom.settle()
  }
  await render()
  assert.equal(container.querySelector('.text-whiteboard-card button'), null)
  assert.doesNotMatch(container.querySelector('[aria-label="文本容器工具"]')?.textContent ?? '', /编辑白板|自己编写|待同步|上游文稿已修改/)
  assert.equal(container.querySelector('.text-whiteboard-stale'), null, '来源已迭代也不额外展示状态')
  assert.equal(getComputedStyle(container.querySelector('.design-canvas-node-content')!).pointerEvents, 'none', '正文仍只读，并保留容器拖动命中')
  state.documents.s.nodes = [{ ...note, content: '', locked: true }]
  await render(); await enter(); await enter(true)
  assert.equal(Boolean(document.querySelector('[aria-label="编辑文本白板"]')), false, '锁定容器双击不编辑')
  state.documents.s.nodes = [{ ...note, content: '' }]
  state.processing.s = { [note.id]: true }
  await render(); await enter(); await enter(true)
  assert.equal(Boolean(document.querySelector('[aria-label="编辑文本白板"]')), false, '处理中容器双击不编辑')
  state.processing.s = {}
  state.documents.s.nodes = [{ ...note, content: '' }, { ...note, id: 'cover', content: '', zIndex: 1, locked: true }]
  await render(); await enter(true)
  assert.equal(Boolean(document.querySelector('[aria-label="编辑文本白板"]')), false, '重定向的双击只命中最上层容器，不穿透打开下层文稿')
  state.documents.s.nodes = [{ ...note, content: '' }]
  await render(); await enter(true)
  assert.ok(document.querySelector('[role="dialog"][aria-label="编辑文本白板"]'))
  const body = document.querySelector('[aria-label="白板正文"]') as HTMLElement
  assert.equal(body.getAttribute('contenteditable'), 'true')
  for (const options of [
    { key: 'Delete' }, { key: 'Backspace' }, { key: ' ', code: 'Space' }, { key: 'z', code: 'KeyZ' },
    { key: 'v', code: 'KeyV' }, { key: 'h', code: 'KeyH' }, { key: '+' }, { key: '-' },
    { key: 'z', code: 'KeyZ', metaKey: true }, { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true },
  ]) await React.act(async () => body.dispatchEvent(new window.KeyboardEvent('keydown', { ...options, bubbles: true, cancelable: true })))
  assert.equal(operations.length, 0, '编辑期间删除、缩放和工具键不操作画布')
  assert.equal(undos + redos, 0, '撤销重做只作用于正文')
  assert.ok(container.querySelector('.design-canvas-viewport.tool-select:not(.is-space-panning):not(.is-zoom-holding)'))
  await React.act(async () => (body as any).editor.commands.insertContent('白板正文'))
  await React.act(async () => body.dispatchEvent(new window.KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true })))
  assert.equal(operations.length, 1)
  assert.equal(operations[0].type, 'node.update')
  assert.equal(operations[0].nodeId, note.id)
  assert.equal(operations[0].patch.contentFormat, 'markdown')
  assert.match(operations[0].patch.content, /白板正文/)
  assert.equal(Boolean(document.querySelector('[aria-label="编辑文本白板"]')), false)

  const prompts: string[] = []
  let release: () => void = () => {}
  sendWorkflow = async prompt => { prompts.push(prompt); await new Promise<void>(resolve => { release = resolve }) }
  const cases = [
    ['note', '生成故事方案', 'short-drama-develop'], ['outline', '确认方案，写剧本', 'short-drama-write'],
    ['script', '确认剧本，做视觉设定', 'short-drama-assets'], ['assets', '生成角色图/场景图', 'media_generate_image'],
    ['assets', '确认设定，拆分镜', 'short-drama-storyboard'],
  ]
  for (const [role, label, instruction] of cases) {
    state.documents.s.nodes = [{ ...note, textRole: role }]
    await render()
    const button = [...container.querySelectorAll<HTMLButtonElement>('[aria-label="文本容器工具"] button')].find(item => item.textContent === label)!
    const before = prompts.length
    await React.act(async () => { button.click(); button.click() })
    assert.equal(prompts.length, before + 1, '同一帧连点只发送一次')
    assert.match(prompts.at(-1)!, new RegExp(instruction!))
    assert.equal(button.disabled, true, '发送确认前禁用重复提交')
    await React.act(async () => release())
    assert.equal(button.disabled, false)
  }
  sendWorkflow = async () => { throw new Error('发送失败') }
  state.documents.s.nodes = [{ ...note, textRole: 'note' }]
  await render()
  const workflowButton = () => [...container.querySelectorAll<HTMLButtonElement>('[aria-label="文本容器工具"] button')].find(item => item.textContent === '生成故事方案')!
  await React.act(async () => workflowButton().click())
  assert.deepEqual(failures, ['发送失败'], '工具栏发送失败明确提示且允许重试')
  assert.equal(workflowButton().disabled, false)
  workflowDisabled = true
  await render(); await enter(true)
  assert.equal(workflowButton().disabled, true)
  const editorWorkflowButton = () => [...document.querySelectorAll<HTMLButtonElement>('.text-whiteboard-dialog button')].find(item => item.textContent === '生成故事方案')!
  const editorSave = () => [...document.querySelectorAll<HTMLButtonElement>('.text-whiteboard-dialog button')].find(item => item.textContent === '保存')!
  assert.equal(editorWorkflowButton().disabled, true)
  assert.equal(editorSave().disabled, false, '会话忙碌只限制发送，不限制空闲文稿保存')
  workflowDisabled = false
  await render()
  const draftBody = document.querySelector('[aria-label="白板正文"]') as any
  await React.act(async () => draftBody.editor.commands.insertContent(' 新想法'))
  const beforeSave = operations.length
  await React.act(async () => editorWorkflowButton().click())
  assert.equal(operations.length, beforeSave + 1, '先保存最新正文再发送请求')
  assert.match(state.documents.s.nodes[0].content, /新想法/)
  assert.ok(document.querySelector('[aria-label="编辑文本白板"]'), '发送失败不关闭白板')
  assert.match(document.querySelector('.text-whiteboard-dialog [role="alert"]')?.textContent ?? '', /发送失败/)
  assert.equal(editorWorkflowButton().disabled, false, '自己的成功保存不应变成并发冲突，失败后能重试')
  sendWorkflow = async prompt => { prompts.push(prompt) }
  await render()
  await React.act(async () => editorWorkflowButton().click())
  assert.equal(operations.length, beforeSave + 1, '重试发送不重复保存文稿')
  assert.equal(Boolean(document.querySelector('[aria-label="编辑文本白板"]')), false)
})
