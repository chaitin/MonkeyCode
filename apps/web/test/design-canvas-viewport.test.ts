/**
 * [INPUT]: 使用画布、桌面中文词表、可控视口尺寸和原生输入事件。
 * [OUTPUT]: 验证工具定位、选区几何和面板内滚轮与画布缩放的边界。
 * [POS]: 画布视口交互回归，覆盖图层和素材两个侧栏。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })

for (const kind of ['image', 'video'] as const) test(`${kind} editor follows dragging and panning offscreen while measured height is reserved for fit`, async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const { createPortal } = createRequire(import.meta.url)('react-dom')
  const observers = new Map<Element, () => void>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  class Observer {
    targets = new Set<Element>()
    callback: () => void
    constructor(callback: () => void) { this.callback = callback }
    observe(target: Element) { this.targets.add(target); observers.set(target, this.callback) }
    disconnect() { this.targets.forEach(target => observers.delete(target)) }
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: Observer })
  let viewportWidth = 1000, viewportHeight = 700, editorWidth = 520, editorHeight = 264
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get() { return this.classList.contains('design-canvas-viewport') ? viewportWidth : 0 } },
    clientHeight: { configurable: true, get() { return this.classList.contains('design-canvas-viewport') ? viewportHeight : 0 } },
    scrollWidth: { configurable: true, get() { return this.classList.contains('design-canvas-image-toolbar') ? 520 : 0 } },
  })
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    const editor = this.classList.contains('test-composer')
    return { x: 0, y: 0, left: 0, top: 0, right: editor ? editorWidth : viewportWidth, bottom: editor ? editorHeight : viewportHeight, width: editor ? editorWidth : viewportWidth, height: editor ? editorHeight : viewportHeight, toJSON() {} }
  }
  window.HTMLElement.prototype.setPointerCapture = () => {}
  window.HTMLElement.prototype.hasPointerCapture = () => false
  const node = { id: kind, type: kind, title: '测试容器', empty: true, source: '', x: 661, y: 361, width: 315, height: 315, zIndex: 0, durationMs: 6000 }
  const state: any = {
    documents: { s: { nodes: [node], updatedAt: 1 } }, loading: {}, processing: {}, errors: {}, splitting: {},
    selected: { s: { nodeIds: [node.id], focusedNodeId: node.id } },
    load: async () => {}, apply: async (_sessionId: string, operation: any) => {
      for (const item of operation.type === 'node.batch' ? operation.operations : [operation]) {
        if (item.type === 'node.move') state.documents.s = { ...state.documents.s, nodes: state.documents.s.nodes.map((value: any) => value.id === item.nodeId ? { ...value, x: item.x, y: item.y } : value) }
      }
    }, media: async () => {}, undo: async () => {}, redo: async () => {}, select: () => {}, syncSelection: async () => {},
  }
  const useDesignCanvas = Object.assign((selector: (value: any) => unknown) => selector(state), { getState: () => state })
  const wrapper = ({ children }: any) => React.createElement('div', null, children)
  const button = ({ children, onClick, disabled, ...rest }: any) => React.createElement('button', { onClick, disabled, 'aria-label': rest['aria-label'] }, children)
  let fitInsets: any
  const loader = createSourceLoader({
    '@/entities/design-canvas/store': { useDesignCanvas },
    './ImageTools': { ImagePromptComposer: () => React.createElement('form', { className: 'test-composer' }, React.createElement('textarea', { 'aria-label': '测试文本输入' }), React.createElement('input', { 'aria-label': '测试数值输入' }), React.createElement('select', { 'aria-label': '测试选择输入' }), React.createElement('div', { contentEditable: true, 'aria-label': '测试富文本输入' })) },
    './VideoTools': {
      VideoNodeContent: () => null,
      VideoPromptComposer: () => React.createElement('form', { className: 'test-composer' }, React.createElement('textarea', { 'aria-label': '测试文本输入' }), React.createElement('input', { 'aria-label': '测试数值输入' }), React.createElement('select', { 'aria-label': '测试选择输入' }), React.createElement('div', { contentEditable: true, 'aria-label': '测试富文本输入' })),
    },
    '@/services/acp': { connect: async () => ({ request: async (method: string) => method === '_monkeyai/workspace/list' ? { entries: [] } : { kind: 'unavailable', reason: 'not_found' } }) },
    '@/shared/notify-error': { notifyError: () => {} },
    'sonner': { toast: { success: () => {}, error: () => {} } },
    './CanvasNavigation': { CanvasNavigation: (props: any) => { fitInsets = props.fitInsets; return null } },
    './CropSelection': { CropSelection: () => null },
    './CanvasHelpMenu': { CanvasHelpMenu: () => null },
    './HtmlElementEditor': { HtmlElementEditor: () => null, installBundledFonts: () => {} },
    './download-image': { canDownloadSvg: () => false, downloadCanvasImage: async () => {} },
    './audio-extraction': { extractAudioFromVideo: async () => { throw new Error('not used') } },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/dropdown-menu': { DropdownMenu: wrapper, DropdownMenuTrigger: button, DropdownMenuContent: ({ children, className, onPointerDown, onWheel }: any) => createPortal(React.createElement('div', { className, onPointerDown, onWheel, 'data-test-canvas-portal': '' }, children), document.body), DropdownMenuRadioGroup: wrapper, DropdownMenuRadioItem: wrapper, DropdownMenuItem: button, DropdownMenuSeparator: () => null },
  })
  const { DesignCanvas } = loader.load(loader.source('features/design-canvas/DesignCanvas.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    if (previous) Object.defineProperty(globalThis, 'ResizeObserver', previous)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
    dom.close()
  })
  await React.act(async () => root.render(React.createElement(DesignCanvas, { sessionId: 's', designPath: '.monkeyai/design/s', designType: kind })))
  const composer = container.querySelector<HTMLElement>(`.design-${kind}-composer-position`)!
  const toolbar = container.querySelector<HTMLElement>('.design-canvas-image-toolbar')!
  assert.equal(toolbar.style.left, '818.5px', '工具栏以容器水平中心为锚点')
  assert.equal(toolbar.style.top, '361px')
  assert.equal(toolbar.style.visibility, '')
  assert.equal(composer.style.left, '818.5px')
  assert.equal(composer.style.top, '688px')
  assert.equal(fitInsets.bottom, kind === 'image' ? 316 : 318, '预留高度不低于默认 280px，视频另保留紧凑适配空间')
  editorWidth = 760; editorHeight = 420
  await React.act(async () => observers.get(container.querySelector('.test-composer')!)!())
  assert.equal(composer.style.left, '818.5px')
  assert.equal(composer.style.top, '688px')
  assert.equal(fitInsets.bottom, 456)
  viewportWidth = 480; viewportHeight = 360
  editorWidth = 432; editorHeight = 216
  await React.act(async () => [...observers.values()].forEach(callback => callback()))
  assert.equal(composer.style.width, '432px')
  assert.equal(composer.style.left, '818.5px')
  assert.equal(composer.style.top, '688px')
  assert.equal(composer.style.getPropertyValue('--canvas-composer-max-height'), '216px')
  assert.equal(toolbar.style.left, '818.5px', '视口变窄时工具栏仍锚在容器中心，不改吸附到边缘')
  assert.equal(toolbar.style.visibility, 'hidden', '容器完全在视口外时，即使工具栏本身较宽也不显示')
  viewportWidth = 1000; viewportHeight = 700
  await React.act(async () => [...observers.values()].forEach(callback => callback()))
  assert.equal(toolbar.style.visibility, '')

  const viewport = container.querySelector<HTMLElement>('.design-canvas-viewport')!
  const pointer = (type: string, x: number, y: number) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1 })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    return event
  }
  await React.act(async () => container.querySelector('[data-canvas-node]')!.dispatchEvent(pointer('pointerdown', 661, 400)))
  await React.act(async () => viewport.dispatchEvent(pointer('pointermove', -939, 1300)))
  assert.equal(composer.style.left, '-781.5px', 'editor must move horizontally with the live drag preview')
  assert.equal(composer.style.top, '1588px', 'editor must follow the container below the viewport rather than stick to the bottom')
  assert.equal(toolbar.style.left, '-781.5px')
  assert.equal(toolbar.style.visibility, 'hidden')
  await React.act(async () => viewport.dispatchEvent(pointer('pointerup', -939, 1300)))
  assert.equal(toolbar.style.visibility, 'hidden', '提交移动后工具栏不能在原位置重新出现')

  for (const label of ['测试文本输入', '测试数值输入', '测试选择输入', '测试富文本输入']) {
    for (const modifiers of [{}, { ctrlKey: true }, { metaKey: true }]) {
      const wheel = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: -1600, deltaY: 900, ...modifiers })
      await React.act(async () => container.querySelector(`[aria-label="${label}"]`)!.dispatchEvent(wheel))
      assert.equal(composer.style.left, '-781.5px', `${label}内滚轮不能平移或缩放画布`)
      assert.equal(composer.style.top, '1588px')
      assert.equal(wheel.defaultPrevented, false, '输入控件保留原生滚轮行为')
    }
  }

  for (const mode of ['画布', '素材']) {
    await React.act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="${mode}"]`)!.click())
    const sidebar = container.querySelector<HTMLElement>('.design-canvas-asset-sidebar')!
    const list = sidebar.querySelector<HTMLElement>('.design-canvas-asset-list')!
    const world = container.querySelector<HTMLElement>('.design-canvas-world')!
    const transform = world.style.transform
    const targets = [sidebar, sidebar.querySelector('header')!, list, list.querySelector('button, p')!, sidebar.querySelector('.design-canvas-asset-upload')!]
    for (const scrollTop of [0, 400]) {
      list.scrollTop = scrollTop
      for (const target of targets) {
        for (const modifiers of [{}, { ctrlKey: true }, { metaKey: true }]) {
          for (const deltaY of [-120, 120]) {
            const wheel = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 30, deltaY, ...modifiers })
            await React.act(async () => target.dispatchEvent(wheel))
            assert.equal(world.style.transform, transform, `${mode}面板内滚轮不能平移或缩放画布`)
            assert.equal(wheel.defaultPrevented, false, '面板保留列表原生滚动，不取消默认行为')
          }
        }
      }
    }
    await React.act(async () => sidebar.querySelector<HTMLButtonElement>('[aria-label="关闭"]')!.click())
  }

  const world = container.querySelector<HTMLElement>('.design-canvas-world')!
  const assertIsolated = async (targets: Element[]) => {
    const transform = world.style.transform
    for (const target of targets) {
      for (const modifiers of [{}, { ctrlKey: true }, { metaKey: true }]) {
        const wheel = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 30, deltaY: 120, ...modifiers })
        await React.act(async () => target.dispatchEvent(wheel))
        assert.equal(world.style.transform, transform, `${target.className} 内滚轮不能平移或缩放画布`)
        assert.equal(wheel.defaultPrevented, false, '浮层保留原生滚轮行为')
      }
    }
  }
  const portals = [...document.querySelectorAll('[data-test-canvas-portal]')]
  assert.ok(portals.length > 0)
  assert.ok(portals.every(portal => !viewport.contains(portal)), '覆盖 DOM 在画布外但 React 冒泡仍经过画布的 Portal')
  await assertIsolated([toolbar, composer, container.querySelector('.test-composer')!, container.querySelector('.design-canvas-global-toolbar')!, ...portals])

  const nodeElement = container.querySelector<HTMLElement>('[data-canvas-node]')!
  await React.act(async () => nodeElement.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 })))
  const contextMenu = container.querySelector('.design-canvas-context-menu')!
  await assertIsolated([contextMenu, contextMenu.querySelector('button')!, contextMenu.querySelector('span')!])
  await React.act(async () => viewport.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  await React.act(async () => viewport.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, clientX: 100, clientY: 100 })))
  const createMenu = container.querySelector<HTMLElement>('.design-canvas-create-menu')!
  assert.ok(createMenu)
  for (const scrollTop of [0, 400]) {
    createMenu.scrollTop = scrollTop
    await assertIsolated([createMenu, createMenu.querySelector('button')!, createMenu.querySelector('svg path')!])
  }
  await React.act(async () => viewport.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))

  const feedback = document.createElement('div')
  feedback.style.overflowY = 'auto'
  feedback.innerHTML = '<p>容器内可滚动反馈</p>'
  nodeElement.append(feedback)
  for (const scrollTop of [0, 400]) {
    feedback.scrollTop = scrollTop
    await assertIsolated([feedback, feedback.firstElementChild!])
  }
  feedback.remove()
  const beforeHandledWheel = world.style.transform
  nodeElement.addEventListener('wheel', event => event.preventDefault(), { once: true })
  await React.act(async () => nodeElement.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 })))
  assert.equal(world.style.transform, beforeHandledWheel, '子控件已处理的滚轮不再由画布重复处理')

  await React.act(async () => viewport.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, deltaX: -1600, deltaY: 900 })))
  assert.equal(composer.style.left, '818.5px')
  assert.equal(composer.style.top, '688px')
  assert.equal(toolbar.style.left, '818.5px')
  assert.equal(toolbar.style.visibility, '', '把容器平移回视口后恢复工具栏')
  await React.act(async () => viewport.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, deltaX: 1600, deltaY: 0 })))
  assert.equal(composer.style.left, '-781.5px', 'panning must move the editor together with the canvas')
  assert.equal(composer.style.top, '688px')
  assert.equal(toolbar.style.left, '-781.5px')
  assert.equal(toolbar.style.visibility, 'hidden', '仅水平方向移出时也不能留下工具栏')
  const beforeNodePan = world.style.transform
  await React.act(async () => nodeElement.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, deltaY: 40 })))
  assert.notEqual(world.style.transform, beforeNodePan, '容器表面仍可平移画布')
  const beforeZoom = world.style.transform
  await React.act(async () => nodeElement.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, ctrlKey: true, deltaY: -60 })))
  assert.notEqual(world.style.transform.match(/scale\(([^)]+)\)/)![1], beforeZoom.match(/scale\(([^)]+)\)/)![1], '容器表面仍可缩放画布')
})
