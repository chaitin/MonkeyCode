/**
 * [INPUT]: 依赖真实画布、菜单规则、DOM 与本机宿主替身。
 * [OUTPUT]: 验证选区菜单、正文编辑入口和运行节点保护。
 * [POS]: 画布右键交互回归；图片能力订阅使用明确的本机设备目标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { canvasContextActions, revealContainerLabelKey } from '../src/features/design-canvas/canvas-context-menu.ts'

test('canvas context actions follow single and multi-selection rules', () => {
  assert.deepEqual(canvasContextActions(1), ['copy', 'rename', 'reveal', 'delete'])
  assert.deepEqual(canvasContextActions(2), ['copy', 'delete'])
  assert.deepEqual(canvasContextActions(8), ['copy', 'delete'])
})

test('only actual busy containers are protected during agent replies, independently of selection', async t => {
  const locale = await initTestI18n('zh-CN', 'en-US', 'ar')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const text = { id: 'note', type: 'text', title: '文本容器', content: '', x: 0, y: 0, width: 400, height: 400, zIndex: 0 }
  const operations: any[] = [], copies: any[] = []
  const state: any = {
    documents: { s: { nodes: [text, { ...text, id: 'filled', content: '已有正文', x: 450 }, { ...text, id: 'locked', locked: true }, { ...text, id: 'processing' }, { id: 'image', type: 'image', source: '', empty: true, x: 0, y: 450, width: 400, height: 400, zIndex: 1 }] } },
    loading: {}, errors: {}, splitting: {}, processing: { s: { processing: true } }, generating: { s: { image: true } }, selected: { s: { nodeIds: [] } },
    load: async () => {}, apply: async (_id: string, operation: any) => { operations.push(operation) },
    duplicate: async (sessionId: string, nodeIds: string[]) => { copies.push({ sessionId, nodeIds }) },
    select: (_id: string, nodeIds: string[], focusedNodeId?: string) => { state.selected.s = { nodeIds, focusedNodeId } },
  }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, disabled, onClick }: any) => React.createElement('button', { disabled, onClick }, children)
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/services/host': { windowTarget: () => undefined, host: { kind: 'electron', platform: 'darwin' } },
    '@/services/acp': { connect: async () => ({ request: async () => ({ kind: 'unavailable' }) }) },
    '@/shared/notify-error': { notifyError: (error: unknown) => { throw error } },
    'sonner': { toast: { success: () => {}, error: () => {} } },
    './CanvasNavigation': { CanvasNavigation: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} },
    './TextWhiteboard': { TextNodeCard: () => null, TextWhiteboardEditor: () => null },
    './ImageTools': { ImagePromptComposer: () => null },
    './audio-extraction': { extractAudioFromVideo: async () => {} },
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: wrapper, DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = async (agentRunning = true) => {
    await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', cwd: '/workspace', designPath: '.monkeyai/design/s', agentRunning })))
  }
  const open = async (id: string, selected = [id]) => {
    state.selected.s = { nodeIds: selected, focusedNodeId: id }
    await render()
    await React.act(async () => container.querySelector(`[data-canvas-node="${id}"]`)!.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 })))
  }
  const action = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('.design-canvas-context-menu button')].find(button => button.textContent === label)!
  await open('note')
  assert.equal(container.querySelector('.design-canvas-agent-running'), null, '不再显示全局运行提示')
  assert.equal(container.querySelector('[data-canvas-node="note"]')!.getAttribute('aria-disabled'), 'false', '正文编辑也不随会话运行锁定')
  for (const label of ['创建副本', '重命名', '删除']) assert.equal(action(label).disabled, false, `空文本的${label}不应被 Agent 回复锁定`)
  assert.equal(action('在访达中显示').disabled, true, '文本没有独立文件，即使在桌面宿主也不能打开 Finder')
  await React.act(async () => { await locale.changeLanguage('en-US') })
  assert.equal(container.querySelector('[role="menu"][aria-label="Item actions"]')?.contains(action('Duplicate')), true)
  assert.equal(action('Show in Finder').title, 'No local file to show for this item')
  await React.act(async () => action('Duplicate').click())
  assert.deepEqual(copies, [{ sessionId: 's', nodeIds: ['note'] }])
  await open('note')
  await React.act(async () => action('Rename').click())
  const input = container.querySelector('[aria-label="Item name"]') as HTMLInputElement
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, '新名称')
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await React.act(async () => { await locale.changeLanguage('ar') })
  assert.equal(container.querySelector('[role="dialog"] input'), input)
  assert.equal(input.value, '新名称')
  assert.equal(input.getAttribute('dir'), 'auto')
  assert.equal(input.getAttribute('aria-label'), locale.t('canvasItem.name'))
  assert.deepEqual(state.selected.s.nodeIds, ['note'])
  await React.act(async () => input.closest('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })))
  assert.deepEqual(operations.pop(), { type: 'node.update', nodeId: 'note', patch: { type: 'text', title: '新名称' } })
  await React.act(async () => { await locale.changeLanguage('zh-CN') })
  await open('note')
  await React.act(async () => action('删除').click())
  assert.deepEqual(operations.pop(), { type: 'node.delete', nodeId: 'note' }, '右键删除必须真正提交操作，而非仅启用按钮')
  await open('filled')
  assert.equal(action('删除').disabled, false, '文本管理不应依赖正文是否为空')
  for (const id of ['locked', 'processing', 'image']) {
    await open(id)
    for (const label of ['创建副本', '重命名', '删除']) assert.equal(action(label).disabled, true, `${id} 的${label}应保留保护`)
    await React.act(async () => container.querySelector('.design-canvas-viewport')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true })))
    assert.deepEqual(operations, [], '快捷键也不能绕过节点保护')
  }
  await open('note', ['note', 'filled'])
  assert.equal(action('删除').disabled, false)
  await React.act(async () => action('删除').click())
  assert.deepEqual(operations.pop(), { type: 'node.batch', operations: [{ type: 'node.delete', nodeId: 'note' }, { type: 'node.delete', nodeId: 'filled' }] })
  await open('note', ['note', 'image'])
  assert.equal(action('删除').disabled, true, '混合选择中的媒体仍受 Agent 运行保护')
  await open('note')
  await React.act(async () => container.querySelector('.design-canvas-viewport')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })))
  assert.deepEqual(operations.pop(), { type: 'node.delete', nodeId: 'note' }, '文本快捷键删除与右键行为一致')
  const viewport = container.querySelector('.design-canvas-viewport') as HTMLElement
  viewport.setPointerCapture = () => {}
  viewport.releasePointerCapture = () => {}
  viewport.hasPointerCapture = () => true
  const pointer = (target: Element, type: string, x: number, y: number, buttons = 1) => {
    const event = new window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y, buttons })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    target.dispatchEvent(event)
  }
  await open('note')
  await React.act(async () => pointer(container.querySelector('[data-canvas-node="note"]')!, 'pointerdown', 10, 10))
  await React.act(async () => pointer(viewport, 'pointermove', 30, 40))
  await React.act(async () => pointer(viewport, 'pointerup', 30, 40, 0))
  assert.deepEqual(operations.pop(), { type: 'node.batch', operations: [{ type: 'node.move', nodeId: 'note', x: 20, y: 30 }] }, '其他节点生成时普通文本可以移动')
  await open('note', ['note', 'filled'])
  await React.act(async () => pointer(container.querySelector('[data-canvas-node="note"]')!, 'pointerdown', 10, 10))
  await React.act(async () => pointer(viewport, 'pointermove', 30, 40))
  state.processing.s.filled = true
  await render()
  await React.act(async () => pointer(viewport, 'pointerup', 30, 40, 0))
  assert.deepEqual(operations, [], '多选拖动途中任一成员开始处理时取消整次移动')
  delete state.processing.s.filled
  state.generating.s = {}
  await render()
  await React.act(async () => container.querySelector('[data-canvas-node="image"]')!.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true })))
  assert.equal(action('删除').disabled, false, '节点完成后立即解锁，不等待 Agent 整轮结束')
  assert.equal(container.querySelector('.design-generation-state'), null, '选中的空容器不被猜测为正在生成')
  await render(false)
  await React.act(async () => container.querySelector('[data-canvas-node="image"]')!.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true })))
  assert.equal(action('删除').disabled, false, 'Agent 结束后未锁定的媒体恢复操作')
})

test('物件菜单随法语文案和画布宽度变化保持在可见区域', async t => {
  const locale = await initTestI18n('zh-CN', 'fr-FR')
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({})
  const { CanvasActionMenu } = loader.load(loader.source('features/design-canvas/CanvasActionMenu.tsx'))
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  let width = 450, labelWidth = 168, measure = () => {}
  const observer = globalThis.ResizeObserver
  globalThis.ResizeObserver = class implements ResizeObserver {
    constructor(cb: ResizeObserverCallback) { measure = () => cb([], this) }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperties(host, { clientWidth: { get: () => width }, clientHeight: { value: 240 } })
  t.after(async () => { await React.act(async () => root.unmount()); globalThis.ResizeObserver = observer; dom.close() })
  const render = () => React.act(async () => root.render(React.createElement(CanvasActionMenu, {
    label: locale.t('canvasItem.menu'), className: 'design-canvas-context-menu', left: 442, top: 230,
  }, React.createElement('button', null, locale.t('canvasItem.fileManager')))))
  await render()
  const menu = host.querySelector<HTMLElement>('[role=menu]')!
  Object.defineProperties(menu, { offsetWidth: { get: () => labelWidth }, offsetHeight: { value: 90 } })
  measure()
  assert.equal(menu.style.left, '274px')
  assert.equal(menu.style.top, '142px')
  await locale.changeLanguage('fr-FR')
  labelWidth = 236; width = 290
  await render()
  measure()
  assert.equal(menu.style.left, '46px')
  assert.equal(menu.textContent, locale.t('canvasItem.fileManager'))
})

test('reveal action uses the native file manager name', () => {
  assert.equal(revealContainerLabelKey('darwin'), 'canvasItem.finder')
  assert.equal(revealContainerLabelKey('win32'), 'canvasItem.explorer')
  assert.equal(revealContainerLabelKey('linux'), 'canvasItem.fileManager')
})
