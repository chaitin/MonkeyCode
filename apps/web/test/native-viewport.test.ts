import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { nativeViewportBounds, nativeViewportObscured } from '../src/features/workspace/native-viewport.ts'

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
  backdrop.remove()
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
  popup.style.pointerEvents = ''
  popup.setAttribute('inert', '')
  assert.equal(nativeViewportObscured(viewport), true, 'a closing popup can be inert while its exit animation remains visible')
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
  sidebar.style.display = 'none'
  assert.equal(nativeViewportObscured(viewport), false)
})

test('native view stays under the browser chrome and clips to a rounded panel corner', () => {
  const dom = new JSDOM('<!doctype html><body></body>')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle')
  Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, value: dom.window.getComputedStyle.bind(dom.window) })
  try {
    const panel = dom.window.document.createElement('div')
    panel.className = 'design-session-canvas'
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
