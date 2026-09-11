import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve, extname } from 'node:path'
import * as React from 'react'
import { fitDiagram, zoomDiagram, snapshotDiagram } from '../src/shared/markdown/diagram-viewport.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const dom = createMarkdownDom()
const require = createRequire(import.meta.url)
const ts = require('typescript')
const { createRoot } = await import('react-dom/client')
const window = document.defaultView!
const globals = ['HTMLButtonElement', 'HTMLInputElement', 'HTMLDivElement', 'HTMLAnchorElement', 'SVGElement', 'Document', 'ShadowRoot', 'XMLSerializer']
const saved = globals.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
globals.forEach(name => Object.defineProperty(globalThis, name, { configurable: true, value: (window as any)[name] }))
let viewportWidth = 900, viewportHeight = 600
Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => viewportWidth })
Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => viewportHeight })
const observers = new Set<() => void>()
class ResizeObserver {
  callback: () => void
  constructor(callback: () => void) { this.callback = callback }
  observe() { observers.add(this.callback) }
  unobserve() {}
  disconnect() { observers.delete(this.callback) }
}
const previousObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: ResizeObserver })
Object.defineProperty(window, 'ResizeObserver', { configurable: true, value: ResizeObserver })
Object.defineProperty(window, 'PointerEvent', { configurable: true, value: window.MouseEvent })
let captured: number | null = null
window.HTMLElement.prototype.setPointerCapture = (id: number) => { captured = id }
window.HTMLElement.prototype.hasPointerCapture = (id: number) => captured === id
window.HTMLElement.prototype.releasePointerCapture = () => { captured = null }
after(() => {
  dom.close()
  globals.forEach((name, i) => saved[i] ? Object.defineProperty(globalThis, name, saved[i]!) : Reflect.deleteProperty(globalThis, name))
  if (previousObserver) Object.defineProperty(globalThis, 'ResizeObserver', previousObserver)
  else Reflect.deleteProperty(globalThis, 'ResizeObserver')
})

for (const diagram of [{ width: 6000, height: 400 }, { width: 600, height: 12000 }, { width: 90, height: 60 }]) {
  test(`fit keeps the complete ${diagram.width}×${diagram.height} diagram inside the viewport`, () => {
    const view = fitDiagram(diagram, { width: 900, height: 600 })
    assert.ok(view.x >= 24 && view.y >= 24)
    assert.ok(view.x + diagram.width * view.scale <= 876)
    assert.ok(view.y + diagram.height * view.scale <= 576)
    const point = { x: 153, y: 291 }
    const zoomed = zoomDiagram(view, view.scale * 3, point)
    assert.ok(Math.abs((point.x - view.x) / view.scale - (point.x - zoomed.x) / zoomed.scale) < 1e-8)
    assert.ok(Math.abs((point.y - view.y) / view.scale - (point.y - zoomed.y) / zoomed.scale) < 1e-8)
  })
}

function svgSource() {
  const container = document.createElement('div')
  container.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" id="diagram" viewBox="-5 -5 600 12000" width="100%" style="max-width: 600px"><style>#diagram .edge {marker-end:url(#arrow)}</style><defs><marker id="arrow"/></defs><g id="last-node" aria-labelledby="label"><text id="label" y="11900">Last node</text><path class="edge" marker-end="url(#arrow)"/></g></svg>'
  return container.firstElementChild as unknown as SVGSVGElement
}

test('viewer SVG keeps the entire viewBox and gives markers, labels and styles independent IDs', () => {
  const original = svgSource()
  const copy = snapshotDiagram(original, 'viewer')
  assert.equal(copy.width, 600)
  assert.equal(copy.height, 12000)
  assert.match(copy.svg, /viewBox="-5 -5 600 12000"/)
  assert.match(copy.svg, /width="600"/)
  assert.match(copy.svg, /height="12000"/)
  assert.match(copy.svg, /#viewer-diagram/)
  assert.match(copy.svg, /url\(#viewer-arrow\)/)
  assert.match(copy.svg, /aria-labelledby="viewer-label"/)
  assert.match(copy.svg, /Last node/)
  assert.equal(original.id, 'diagram')
  assert.equal(original.getAttribute('width'), '100%')
})

let defaultPrevented = false
const dependencies: Record<string, any> = {
  '@hugeicons/core-free-icons': await import('@hugeicons/core-free-icons'),
  'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
  'markstream-react': { MermaidBlockNode: (props: any) => React.createElement('button', { onClick: () => {
    const event = { svgElement: svgSource(), defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
    props.onOpenModal(event)
    defaultPrevented = event.defaultPrevented
  } }, 'Open diagram') },
}
const cache = new Map<string, any>()
function load(file: string): any {
  if (cache.has(file)) return cache.get(file)
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  new Function('require', 'exports', 'module', code)((name: string) => {
    if (name in dependencies) return dependencies[name]
    if (name.endsWith('.css')) return {}
    let target = name.startsWith('@monkeyai/ui/components/') ? resolve(import.meta.dirname, '../../../packages/ui/src/components', name.split('/').at(-1)!)
      : name.startsWith('.') ? resolve(dirname(file), name) : undefined
    if (target) { if (!extname(target)) target += existsSync(target + '.tsx') ? '.tsx' : '.ts'; return load(target) }
    return createRequire(file)(name)
  }, module.exports, module)
  cache.set(file, module.exports)
  return module.exports
}
const { MermaidBlock } = load(resolve(import.meta.dirname, '../src/shared/markdown/MermaidBlock.tsx'))

for (const dark of [false, true]) test(`real dialog supports fit, zoom, pointer pan and close in ${dark ? 'dark' : 'light'} mode`, async t => {
  document.documentElement.classList.toggle('dark', dark)
  viewportWidth = 900; viewportHeight = 600
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.clear() })
  await React.act(async () => root.render(React.createElement(React.StrictMode, null, React.createElement(MermaidBlock, { node: {}, isDark: dark }))))
  await React.act(async () => container.querySelector('button')!.click())
  await dom.settle()
  assert.equal(defaultPrevented, true, 'must replace the broken upstream modal')
  const dialog = document.querySelector('[role="dialog"]')!
  assert.ok(dialog && !container.contains(dialog), 'Dialog uses a portal, escaping the preview clipping')
  const viewport = dialog.querySelector<HTMLElement>('.mermaid-viewer-viewport')!
  const diagram = dialog.querySelector<HTMLElement>('.mermaid-viewer-diagram')!
  assert.ok(diagram.textContent!.includes('Last node'))
  const initial = diagram.style.transform
  assert.match(initial, /scale\(0\.046\)/)
  const click = async (key: string) => React.act(async () => (dialog.querySelector(`[aria-label="diagram.${key}"]`) as HTMLButtonElement).click())
  await click('zoomIn')
  assert.notEqual(diagram.style.transform, initial)
  await click('actualSize')
  assert.match(diagram.style.transform, /scale\(1\)/)
  const beforePan = diagram.style.transform
  const pointer = async (type: string, x: number, y: number) => {
    const event = new window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    await React.act(async () => viewport.dispatchEvent(event))
  }
  await pointer('pointerdown', 100, 100)
  await pointer('pointermove', 180, 140)
  assert.equal(viewport.dataset.dragging, 'true')
  assert.notEqual(diagram.style.transform, beforePan)
  await pointer('pointerup', 180, 140)
  assert.equal(viewport.dataset.dragging, undefined)
  const wheel = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 50, clientX: 250, clientY: 200 })
  await React.act(async () => viewport.dispatchEvent(wheel))
  assert.equal(wheel.defaultPrevented, true, 'wheel must zoom without scrolling the conversation')
  await click('fit')
  assert.equal(diagram.style.transform, initial)
  viewportWidth = 600; viewportHeight = 400
  await React.act(async () => observers.forEach(callback => callback()))
  assert.notEqual(diagram.style.transform, initial, 'fit follows a resized window')
  await React.act(async () => viewport.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, key: '+' })))
  assert.ok(!diagram.style.transform.includes('scale(0.029333333333333333)'))
  await click('close')
  await dom.settle()
  assert.equal(document.querySelector('[role="dialog"]'), null)
})
