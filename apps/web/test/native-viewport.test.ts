/**
 * [INPUT]: 依赖 node:test、JSDOM 与 native-viewport 的遮挡和边界判断。
 * [OUTPUT]: 验证无 role 悬浮提示、压住遮罩中心的文件树抽屉与调宽遮罩、弹窗、Toast 和登录导入气泡的遮挡来源、动画目标筛选、透明节点过滤、嵌套面板及独立工具卡片的圆角裁切。
 * [POS]: web/test 中的原生预览几何回归；组件生命周期由 session-results.test.ts 验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { nativeViewportBounds, nativeViewportMotionTarget, nativeViewportObscured, nativeViewportObstruction } from '../src/features/workspace/native-viewport.ts'

const { JSDOM } = createRequire(import.meta.url)('jsdom')

test('overlay detection checks geometry, stacking, transparent blockers, and ancestor dialogs', t => {
  const dom = new JSDOM('<!doctype html><body></body>')
  for (const [key, value] of Object.entries({ document: dom.window.document, getComputedStyle: dom.window.getComputedStyle.bind(dom.window) })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key) })
  }
  t.after(() => dom.window.close())
  const viewport = document.createElement('div')
  document.body.append(viewport)
  viewport.getBoundingClientRect = () => new dom.window.DOMRect(500, 100, 500, 600)
  const popup = document.createElement('div')
  popup.setAttribute('role', 'menu')
  document.body.append(popup)
  let hits: Element[] = [popup, viewport]
  document.elementsFromPoint = () => hits
  let rect = new dom.window.DOMRect(100, 200, 300, 200)
  popup.getClientRects = () => [rect] as unknown as DOMRectList
  assert.equal(nativeViewportObscured(viewport), false)
  rect = new dom.window.DOMRect(200, 200, 300, 200)
  assert.equal(nativeViewportObscured(viewport), false, 'touching edges is not overlap')
  rect = new dom.window.DOMRect(450, 200, 300, 200)
  assert.equal(nativeViewportObscured(viewport), true)
  const obstruction = nativeViewportObstruction(viewport)!
  assert.equal(obstruction.element, popup)
  assert.equal(obstruction.reason, 'hit-test')
  assert.deepEqual(obstruction.overlap, { x: 500, y: 200, width: 250, height: 200 })
  assert.equal(obstruction.bounds, rect)
  hits = [viewport, popup]
  assert.equal(nativeViewportObscured(viewport), false, 'a menu painted behind the viewport is not an obstruction')
  const blocker = document.createElement('div')
  blocker.setAttribute('data-base-ui-inert', '')
  hits = [blocker, popup, viewport]
  assert.equal(nativeViewportObscured(viewport), true, 'transparent Base UI click blockers are skipped during hit testing')
  popup.style.visibility = 'hidden'
  assert.equal(nativeViewportObscured(viewport), false)
  popup.style.visibility = ''
  popup.getClientRects = () => [] as unknown as DOMRectList
  assert.equal(nativeViewportObscured(viewport), false)
  const backdrop = document.createElement('div')
  backdrop.setAttribute('data-slot', 'dialog-overlay')
  backdrop.getClientRects = () => [new dom.window.DOMRect(0, 0, 1200, 800)] as unknown as DOMRectList
  document.body.append(backdrop)
  hits = [backdrop, viewport]
  assert.equal(nativeViewportObscured(viewport), true, 'a full-window backdrop covers the preview even if its dialog is elsewhere')
  backdrop.removeAttribute('data-slot')
  for (const className of ['composer-scrim', 'workspace-chat-resize-shield', 'files-tree-scrim', 'files-tree-resize-shield']) {
    backdrop.className = className
    assert.equal(nativeViewportObscured(viewport), true, `${className} 盖住原生预览时让出绘制与指针命中`)
  }
  const composer = document.createElement('div')
  composer.className = 'conversation-composer'
  composer.setAttribute('data-expanded', 'true')
  const stack = document.createElement('div')
  stack.className = 'composer-stack'
  stack.getClientRects = () => [new dom.window.DOMRect(400, 150, 500, 400)] as unknown as DOMRectList
  composer.append(backdrop, stack)
  document.body.append(composer)
  backdrop.className = 'composer-scrim'
  hits = [stack, viewport]
  assert.equal(nativeViewportObstruction(viewport)?.element, stack, '输入框压住遮罩中心时仍识别展开面板，而非让原生预览盖住输入框')
  composer.remove()
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  dialog.getClientRects = () => [new dom.window.DOMRect(0, 0, 1200, 800)] as unknown as DOMRectList
  document.body.append(dialog)
  dialog.append(viewport)
  hits = [viewport, dialog]
  assert.equal(nativeViewportObscured(viewport), false, 'the dialog containing the preview does not obscure its own child')
  popup.getClientRects = () => [rect] as unknown as DOMRectList
  popup.style.pointerEvents = 'none'
  assert.equal(nativeViewportObscured(viewport), true, 'non-interactive overlays still paint even when absent from hit testing')
  assert.equal(nativeViewportObstruction(viewport)?.reason, 'pointer-events-none')
  popup.style.pointerEvents = ''
  popup.setAttribute('inert', '')
  assert.equal(nativeViewportObscured(viewport), true, 'a closing popup can be inert while its exit animation remains visible')
  assert.equal(nativeViewportObstruction(viewport)?.reason, 'inert')
  popup.style.opacity = '0'
  assert.equal(nativeViewportObscured(viewport), false, 'an invisible closing popup must not keep the preview hidden')
  popup.style.opacity = '0.5'
  assert.equal(nativeViewportObscured(viewport), true, 'a partially faded popup still covers the preview')
  popup.style.opacity = ''
  const portal = document.createElement('div')
  document.body.append(portal)
  portal.append(popup)
  portal.style.opacity = '0'
  assert.equal(nativeViewportObscured(viewport), false, 'a transparent portal makes its popup invisible too')
  portal.style.opacity = '1'
  assert.equal(nativeViewportObscured(viewport), true, 'a visible portal restores its popup obstruction')
  portal.remove()
  popup.remove()
  const sidebar = document.createElement('div')
  sidebar.setAttribute('data-slot', 'sidebar-container')
  document.body.append(sidebar)
  sidebar.getClientRects = () => [new dom.window.DOMRect(0, 0, 72, 800)] as unknown as DOMRectList
  assert.equal(nativeViewportObscured(viewport), false, 'an icon rail that only touches the preview does not cover it')
  sidebar.getClientRects = () => [new dom.window.DOMRect(0, 0, 504, 800)] as unknown as DOMRectList
  assert.equal(nativeViewportObscured(viewport), false, 'a one-pixel border does not count as the sidebar covering the preview')
  sidebar.getClientRects = () => [new dom.window.DOMRect(0, 0, 540, 800)] as unknown as DOMRectList
  assert.equal(nativeViewportObscured(viewport), true, 'a hover-expanded sidebar paints over the native preview')
  assert.equal(nativeViewportObstruction(viewport)?.element, sidebar)
  assert.equal(nativeViewportObstruction(viewport)?.reason, 'sidebar-overlap')
  sidebar.style.display = 'none'
  assert.equal(nativeViewportObscured(viewport), false)
  sidebar.style.display = ''
  sidebar.style.opacity = '0'
  assert.equal(nativeViewportObscured(viewport), false, 'an invisible sidebar does not obscure the preview')
})

test('file tree drawer obscures the native preview when it covers the scrim hit-test point', t => {
  const dom = new JSDOM('<!doctype html><body><div class="files-workspace" data-narrow="true"><button class="files-tree-scrim"></button><aside class="files-tree"><button id="row">index.html</button></aside><section><div id="viewport"></div></section></div></body>')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle')
  Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, value: dom.window.getComputedStyle.bind(dom.window) })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'getComputedStyle', previous); else Reflect.deleteProperty(globalThis, 'getComputedStyle'); dom.window.close() })
  const document = dom.window.document
  const workspace = document.querySelector('.files-workspace') as HTMLElement
  const tree = document.querySelector('.files-tree') as HTMLElement
  const scrim = document.querySelector('.files-tree-scrim') as HTMLElement
  const row = document.querySelector('#row') as HTMLElement
  const viewport = document.querySelector('#viewport') as HTMLElement
  let width = 580
  viewport.getBoundingClientRect = () => new dom.window.DOMRect(0, 48, width, 600)
  scrim.getClientRects = () => (scrim.hidden ? [] : [new dom.window.DOMRect(0, 0, width, 648)]) as unknown as DOMRectList
  tree.getClientRects = () => (tree.hidden ? [] : [new dom.window.DOMRect(0, 0, 260, 648)]) as unknown as DOMRectList
  document.elementsFromPoint = (x: number) => !tree.hidden && x < 260 ? [row, tree, scrim, viewport] : scrim.hidden ? [viewport] : [scrim, viewport]
  assert.equal(nativeViewportObstruction(viewport)?.element, scrim, '抽屉未覆盖预览中心时可命中遮罩')
  width = 380
  const obstruction = nativeViewportObstruction(viewport)
  assert.equal(obstruction?.element, tree, '抽屉压住遮罩命中点时仍识别文件树本身')
  assert.equal(obstruction?.reason, 'hit-test')
  assert.deepEqual(obstruction?.overlap, { x: 0, y: 48, width: 260, height: 600 })
  assert.equal(nativeViewportMotionTarget(tree, viewport), true)
  tree.hidden = true
  scrim.hidden = true
  assert.equal(nativeViewportObscured(viewport), false, '收起目录后恢复原生预览')
  tree.hidden = false
  workspace.dataset.narrow = 'false'
  viewport.getBoundingClientRect = () => new dom.window.DOMRect(260, 48, 740, 600)
  assert.equal(nativeViewportObscured(viewport), false, '宽面板的并排目录不暂停预览')
  assert.equal(nativeViewportMotionTarget(tree, viewport), false)
})

for (const [name, attribute] of [['Sonner toast', 'data-sonner-toast'], ['Base UI tooltip', 'data-slot="tooltip-content"']] as const) test(`${name} without an ARIA role yields the native preview only while visibly overlapping`, t => {
  const dom = new JSDOM(`<!doctype html><body><div id="viewport"></div><div id="portal"><div ${attribute} data-open><span>提示</span></div></div></body>`)
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle')
  Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, value: dom.window.getComputedStyle.bind(dom.window) })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'getComputedStyle', previous); else Reflect.deleteProperty(globalThis, 'getComputedStyle'); dom.window.close() })
  const document = dom.window.document
  const viewport = document.querySelector('#viewport') as HTMLElement
  const toast = document.querySelector(`[${attribute}]`) as HTMLElement
  const toaster = toast.parentElement!
  viewport.getBoundingClientRect = () => new dom.window.DOMRect(500, 100, 500, 600)
  let rect = new dom.window.DOMRect(650, 550, 300, 100)
  toast.getClientRects = () => [rect] as unknown as DOMRectList
  document.elementsFromPoint = () => [toast.firstElementChild!, toast, viewport]
  assert.equal(nativeViewportObstruction(viewport)?.element, toast, '提示没有 ARIA role 也应识别')
  assert.equal(nativeViewportMotionTarget(toast, viewport), true)
  assert.equal(nativeViewportMotionTarget(toaster, viewport), true, 'toast 容器动画同样需要跟踪')
  rect = new dom.window.DOMRect(100, 550, 300, 100)
  assert.equal(nativeViewportObscured(viewport), false, '提示完全位于聊天区时不暂停预览')
  rect = new dom.window.DOMRect(650, 550, 300, 100)
  toast.style.opacity = '0'
  assert.equal(nativeViewportObscured(viewport), false)
  toast.style.opacity = '0.5'
  assert.equal(nativeViewportObscured(viewport), true, '入场和退场中仍绘制的提示要保留在前面')
  toaster.style.opacity = '0'
  assert.equal(nativeViewportObscured(viewport), false)
  toaster.style.opacity = '1'
  toast.remove()
  assert.equal(nativeViewportObscured(viewport), false, '提示移除后允许恢复原生预览')
})

test('login offer bubble yields the native preview only while it overlaps the page', t => {
  const dom = new JSDOM('<!doctype html><body><div id="viewport"></div><div class="design-browser-login"><button type="button">导入</button></div></body>')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle')
  Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, value: dom.window.getComputedStyle.bind(dom.window) })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'getComputedStyle', previous); else Reflect.deleteProperty(globalThis, 'getComputedStyle'); dom.window.close() })
  const document = dom.window.document
  const viewport = document.querySelector('#viewport') as HTMLElement
  const bubble = document.querySelector('.design-browser-login') as HTMLElement
  viewport.getBoundingClientRect = () => new dom.window.DOMRect(200, 40, 800, 600)
  let rect = new dom.window.DOMRect(980, 520, 280, 72)
  bubble.getClientRects = () => [rect] as unknown as DOMRectList
  document.elementsFromPoint = () => [bubble.firstElementChild!, bubble, viewport]
  assert.equal(nativeViewportObstruction(viewport)?.element, bubble)
  assert.equal(nativeViewportMotionTarget(bubble, viewport), true)
  rect = new dom.window.DOMRect(1020, 520, 280, 72)
  assert.equal(nativeViewportObscured(viewport), false, '气泡还在页面右边外面时不暂停预览')
})

test('motion tracking covers overlays and their ancestors but skips unrelated and decorative elements', t => {
  const dom = new JSDOM('<!doctype html><body><main><div id="viewport"></div></main><section><div role="menu"><span id="spinner"></span></div></section><div data-slot="sidebar-container"></div><footer></footer></body>')
  t.after(() => dom.window.close())
  const document = dom.window.document
  const viewport = document.querySelector('#viewport') as HTMLElement
  for (const selector of ['#viewport', 'main', '[role="menu"]', 'section', '[data-slot="sidebar-container"]']) {
    assert.equal(nativeViewportMotionTarget(document.querySelector(selector)!, viewport), true, selector)
  }
  for (const selector of ['#spinner', 'footer']) {
    assert.equal(nativeViewportMotionTarget(document.querySelector(selector)!, viewport), false, selector)
  }
})

test('nested square workspace panels do not hide an outer rounded preview corner', t => {
  const dom = new JSDOM('<!doctype html><body><div class="session-workspace-tools"><aside class="workspace-panel"><div id="viewport"></div></aside></div></body>')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle')
  Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, value: dom.window.getComputedStyle.bind(dom.window) })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'getComputedStyle', previous); else Reflect.deleteProperty(globalThis, 'getComputedStyle'); dom.window.close() })
  const outer = dom.window.document.querySelector('.session-workspace-tools') as HTMLElement
  const inner = dom.window.document.querySelector('.workspace-panel') as HTMLElement
  const viewport = dom.window.document.querySelector('#viewport') as HTMLElement
  outer.getBoundingClientRect = inner.getBoundingClientRect = () => new dom.window.DOMRect(8, 8, 800, 600)
  viewport.getBoundingClientRect = () => new dom.window.DOMRect(9, 100, 798, 507)
  for (const radius of [14, 22]) {
    outer.style.borderRadius = `${radius}px`
    assert.equal(nativeViewportBounds(viewport).radius, radius, '矩形内层不能遮住真正的外层圆角')
    inner.style.borderRadius = '6px'
    assert.equal(nativeViewportBounds(viewport).radius, radius, '内外同时贴角时保留较大的裁切范围')
    inner.style.borderRadius = ''
  }
  inner.style.borderRadius = '10px'
  inner.getBoundingClientRect = () => new dom.window.DOMRect(108, 108, 600, 400)
  viewport.getBoundingClientRect = () => new dom.window.DOMRect(109, 150, 598, 357)
  assert.equal(nativeViewportBounds(viewport).radius, 10, '不贴外层边缘时只使用内层圆角')
  inner.style.borderRadius = ''
  assert.equal(nativeViewportBounds(viewport).radius, 0, '远离外层圆角的预览保持矩形')
})

test('native view stays under the browser chrome and clips to a rounded panel corner', () => {
  const dom = new JSDOM('<!doctype html><body></body>')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle')
  Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, value: dom.window.getComputedStyle.bind(dom.window) })
  try {
    const panel = dom.window.document.createElement('div')
    panel.className = 'session-workspace-tools'
    panel.style.borderRadius = '14px'
    const browser = dom.window.document.createElement('div')
    browser.className = 'workspace-browser'
    const chrome = dom.window.document.createElement('div')
    chrome.className = 'design-browser-chrome'
    const viewport = dom.window.document.createElement('div')
    viewport.className = 'workspace-browser-viewport'
    browser.append(chrome, viewport)
    panel.append(browser)
    dom.window.document.body.append(panel)
    panel.getBoundingClientRect = () => new dom.window.DOMRect(8, 8, 800, 600)
    chrome.getBoundingClientRect = () => new dom.window.DOMRect(9, 9, 798, 88)
    viewport.getBoundingClientRect = () => new dom.window.DOMRect(197, 9, 610, 598)
    const covered = nativeViewportBounds(viewport)
    assert.equal(covered.y, 97)
    assert.equal(covered.height, 510)
    assert.equal(covered.radius, 14)
    assert.equal(covered.squareTop, true, '工具栏下沿保持直角，底部继续沿外框裁切')
    viewport.getBoundingClientRect = () => new dom.window.DOMRect(197, 97, 400, 400)
    assert.equal(nativeViewportBounds(viewport).radius, 0)
    panel.className = 'workspace-panel'
    panel.style.borderRadius = '14px'
    viewport.getBoundingClientRect = () => new dom.window.DOMRect(9, 98, 798, 509)
    assert.equal(nativeViewportBounds(viewport).radius, 14, 'workspace cards clip the native view to the same corner')
  } finally {
    if (previous) Object.defineProperty(globalThis, 'getComputedStyle', previous)
    else Reflect.deleteProperty(globalThis, 'getComputedStyle')
    dom.window.close()
  }
})


test('native previews follow the rounded workbench card inside a square workspace', t => {
  const dom = new JSDOM('<!doctype html><body><div class="session-workspace-tools"><section class="workbench-pane"><aside class="workspace-panel"><div id="viewport"></div></aside></section></div></body>')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle')
  Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, value: dom.window.getComputedStyle.bind(dom.window) })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'getComputedStyle', previous); else Reflect.deleteProperty(globalThis, 'getComputedStyle'); dom.window.close() })
  const card = dom.window.document.querySelector('.workbench-pane') as HTMLElement
  const viewport = dom.window.document.querySelector('#viewport') as HTMLElement
  card.style.borderRadius = '22px'
  card.getBoundingClientRect = () => new dom.window.DOMRect(324, 36, 1108, 628)
  viewport.getBoundingClientRect = () => new dom.window.DOMRect(325, 127, 1106, 536)
  assert.equal(nativeViewportBounds(viewport).radius, 22, '浏览器、HTML 和 Office 贴卡片底边时沿用外框圆角')
  assert.equal(nativeViewportBounds(viewport).squareTop, true)
  viewport.getBoundingClientRect = () => new dom.window.DOMRect(325, 37, 1106, 626)
  assert.equal(nativeViewportBounds(viewport).squareTop, undefined, '贴着完整外框时保留顶部圆角')
  viewport.getBoundingClientRect = () => new dom.window.DOMRect(325, 127, 1106, 400)
  assert.equal(nativeViewportBounds(viewport).radius, 0, '离开圆角处不额外裁切正文')
})
