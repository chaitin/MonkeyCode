/**
 * [INPUT]: 依赖真实画布导航、简中与阿语词条、DOM 和模拟的视口。
 * [OUTPUT]: 验证适配、缩放、小地图命中和切换语言后的坐标。
 * [POS]: 渲染端画布视口行为回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import * as React from 'react'
import type { CanvasNode } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'

const require = createRequire(import.meta.url)
const i18n: typeof import('i18next').default = require('i18next').createInstance()
before(async () => {
  const loader = createSourceLoader({})
  const resources = Object.fromEntries(['zh-CN', 'ar'].map(locale => {
    const { canvasView } = loader.load(loader.source(`shared/i18n/locales/${locale}.ts`)).default
    return [locale, { translation: { canvasView } }]
  }))
  await i18n.use(require('react-i18next').initReactI18next).init({ lng: 'zh-CN', resources })
})

const Passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children)

test('canvas navigation keeps separate compact buttons without an embossed toolbar plate', () => {
  const css = readFileSync(new URL('../src/features/design-canvas/design-canvas.css', import.meta.url), 'utf8')
  const emboss = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8')
  const body = (selector: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(match => match[1].trim() === selector)?.[2] ?? ''
  const bar = body('.design-canvas-navigation-bar')
  assert.match(bar, /gap:\s*6px;/)
  assert.match(bar, /padding:\s*0;/)
  assert.match(bar, /background:\s*transparent;/)
  assert.match(bar, /box-shadow:\s*none;/)
  const button = body('.design-canvas-navigation-bar button')
  assert.match(button, /width:\s*auto;/)
  assert.match(button, /min-width:\s*28px;/)
  assert.match(button, /height:\s*28px;/)
  assert.match(button, /border-radius:\s*10px;/)
  assert.match(button, /background:\s*color-mix\(in oklab, var\(--foreground\) 6%, var\(--background\)\);/)
  assert.match(body('.design-canvas-navigation-bar button.design-navigation-zoom'), /width:\s*auto;/)
  assert.doesNotMatch(emboss, /\.design-canvas-navigation-bar\b/, 'themes must not replace the standalone buttons with a shared plate')
})

test('glacier canvas default surface stays lighter than the shell without replacing custom colors or wallpaper', () => {
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  const viewport = rules.filter(match => match[1].includes(".design-canvas-viewport"))
  assert.match(viewport[0][2], /background-color:\s*var\(--canvas-bg, var\(--canvas-default-bg\)\);/)
  assert.match(viewport[0][2], /--canvas-default-bg:\s*transparent;/, 'other embossed themes retain their default')
  const blue = viewport.find(match => match[1].trim() === ":root:not(.dark) .design-canvas-viewport")
  assert.ok(blue)
  assert.match(blue[2], /--canvas-default-bg:\s*#fff;/)
  assert.doesNotMatch(blue[2], /--canvas-bg:/, 'saved custom canvas colors must not be overwritten')
  const wallpaper = readFileSync(new URL('../src/shared/theme/background.css', import.meta.url), 'utf8')
  assert.match(wallpaper, /html:root\[data-custom-background\] \.app-shell \.design-canvas-viewport\s*\{\s*background-color: var\(--canvas-bg, var\(--theme-surface-veil\)\);/)
})

test('zoom dropdown does not inherit the generic embossed menu trigger or its outer focus ring', t => {
  const dom = createMarkdownDom()
  t.after(() => dom.close())
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim().startsWith(":root:is([data-theme='century-blue'], [data-theme='textured-gray']) button:is(") && match[1].includes("[data-slot='dropdown-menu-trigger']"))
  assert.equal(rules.length, 2)
  // JSDOM does not emulate keyboard modality; use focus to exercise focus-visible selectors.
  const selector = (rule: RegExpMatchArray) => rule[1].trim().replaceAll(':focus-visible', ':focus')
  const zoom = document.createElement('button')
  zoom.className = 'design-navigation-zoom'
  zoom.dataset.slot = 'dropdown-menu-trigger'
  zoom.setAttribute('aria-haspopup', 'menu')
  const regular = zoom.cloneNode() as HTMLButtonElement
  regular.className = ''
  document.body.append(zoom, regular)
  for (const theme of ['century-blue', 'textured-gray']) {
    document.documentElement.dataset.theme = theme
    zoom.focus()
    assert.equal(document.activeElement, zoom)
    assert.ok(rules.every(match => !zoom.matches(selector(match))), `${theme}: zoom must retain the flat navigation appearance and inset keyboard focus`)
    regular.focus()
    assert.ok(rules.every(match => regular.matches(selector(match))), `${theme}: other dropdowns must keep their themed appearance and focus indicator`)
  }
})

test('fit responds to viewport and editor resizing but preserves manual views and active node drags', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const observers = new Set<() => void>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  class Observer {
    callback: () => void
    constructor(callback: () => void) { this.callback = callback }
    observe() { observers.add(this.callback) }
    disconnect() { observers.delete(this.callback) }
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: Observer })
  const loader = createSourceLoader({
    '@monkeyai/ui/components/dropdown-menu': {
      DropdownMenu: Passthrough, DropdownMenuTrigger: Passthrough, DropdownMenuContent: Passthrough,
      DropdownMenuItem: ({ children, onClick }: any) => React.createElement('button', { onClick }, children),
      DropdownMenuSeparator: Passthrough, DropdownMenuShortcut: Passthrough,
    },
    './CanvasSettings': { CanvasSettingsButton: () => null, CanvasSettingsPanel: () => null },
  })
  const { CanvasNavigation } = loader.load(loader.source('features/design-canvas/CanvasNavigation.tsx'))
  const container = document.createElement('div')
  const viewport = document.createElement('div')
  let width = 1000, height = 700
  Object.defineProperties(viewport, { clientWidth: { get: () => width }, clientHeight: { get: () => height } })
  document.body.append(container, viewport)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    if (previous) Object.defineProperty(globalThis, 'ResizeObserver', previous)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
    dom.close()
  })
  const calls: any[] = []
  const node = { id: 'image', type: 'image', source: '', x: 100, y: 100, width: 315, height: 315, zIndex: 0 }
  const props = {
    viewport: { current: viewport }, nodes: [node], offset: { x: 0, y: 0 }, scale: 1, fitMode: true, fitRevision: 0,
    fitInsets: { top: 72, bottom: 316, left: 24, right: 24 }, focusedNodeId: node.id,
    appearance: {}, onAppearance: () => {}, onView: (...args: any[]) => calls.push(args),
  }
  const render = async () => { await React.act(async () => root.render(React.createElement(CanvasNavigation, props))) }
  await render()
  assert.equal(calls.length, 1)
  assert.ok(calls[0][0].y + (node.y + node.height) * calls[0][1] <= height - 316)
  props.focusedNodeId = 'other'
  await render()
  assert.equal(calls.length, 1, 'selecting a container must not refit or zoom the canvas')
  props.nodes = [{ ...node, x: 120 }]
  await render()
  assert.equal(calls.length, 1, 'drag updates must not keep recentering the viewport')
  width = 600; height = 500
  await React.act(async () => observers.forEach(callback => callback()))
  assert.equal(calls.length, 2)
  assert.ok(calls[1][1] < calls[0][1])
  props.fitInsets = { ...props.fitInsets, bottom: 350 }
  await render()
  assert.equal(calls.length, 2, 'opening the composer must not zoom')
  props.nodes = [{ ...node, width: 225, height: 400 }]
  props.fitRevision++
  await render()
  assert.equal(calls.length, 3, '成功切换比例后即使没有 Agent 运行也应重新适配')
  assert.ok(calls[2][0].y + (node.y + 400) * calls[2][1] <= height - 350)
  props.fitMode = false
  await render()
  height = 600
  await React.act(async () => observers.forEach(callback => callback()))
  props.fitRevision++
  await render()
  assert.equal(calls.length, 3, 'manual zoom and pan must not be reset by resize or a fit request')
  await React.act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '合适')!.click())
  assert.equal(calls.length, 4)
  assert.equal(calls[3][2], 'fit')
  assert.ok(calls[3][0].y + (node.y + 400) * calls[3][1] <= height - 350)
})

test('prototype fit keeps the first screen readable during generation and preserves manual scrolling', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  const observers = new Set<() => void>()
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class {
    callback: () => void
    constructor(callback: () => void) { this.callback = callback }
    observe() { observers.add(this.callback) }
    disconnect() { observers.delete(this.callback) }
  } })
  const loader = createSourceLoader({
    '@monkeyai/ui/components/dropdown-menu': {
      DropdownMenu: Passthrough, DropdownMenuTrigger: Passthrough, DropdownMenuContent: Passthrough,
      DropdownMenuItem: ({ children, onClick }: any) => React.createElement('button', { onClick }, children),
      DropdownMenuSeparator: Passthrough, DropdownMenuShortcut: Passthrough,
    },
    './CanvasSettings': { CanvasSettingsButton: () => null, CanvasSettingsPanel: () => null },
  })
  const { CanvasNavigation } = loader.load(loader.source('features/design-canvas/CanvasNavigation.tsx'))
  const container = document.createElement('div')
  const viewport = document.createElement('div')
  let width = 1000
  Object.defineProperties(viewport, { clientWidth: { get: () => width }, clientHeight: { value: 700 } })
  document.body.append(container, viewport)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    if (previous) Object.defineProperty(globalThis, 'ResizeObserver', previous)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
    dom.close()
  })
  const calls: any[] = []
  const page: CanvasNode = { id: 'page', type: 'html', entry: 'artifacts/page/index.html', x: -200, y: 100, width: 1440, height: 4000, zIndex: 0 }
  const props = {
    viewport: { current: viewport }, nodes: [page] as CanvasNode[], offset: { x: 0, y: 0 }, scale: 1,
    fitMode: true, fitWebPages: true, followNodeChanges: true,
    fitInsets: { top: 72, bottom: 24, left: 140, right: 140 }, focusedNodeId: page.id,
    appearance: {}, onAppearance: () => {}, onView: (...args: any[]) => calls.push(args),
  }
  const render = async () => { await React.act(async () => root.render(React.createElement(CanvasNavigation, props))) }
  await render()
  assert.equal(calls.length, 1)
  assert.equal(calls[0][1], .5)
  assert.equal(calls[0][0].y + page.y * calls[0][1], 72)
  props.nodes = [{ ...page, height: 20000 }]
  await render()
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1], calls[0], '生成内容变长后仍保持宽度及首屏位置')
  props.focusedNodeId = 'other'
  await render()
  assert.equal(calls.length, 2, '点选不改变镜头')
  props.fitMode = false
  props.offset = { x: 240, y: -900 }
  props.scale = .65
  props.nodes = [{ ...page, height: 40000 }]
  await render()
  width = 800
  await React.act(async () => observers.forEach(callback => callback()))
  assert.equal(calls.length, 2, '手动滚动后生成及视口变化不能抢回镜头')
  await React.act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '合适')!.click())
  assert.equal(calls.length, 3)
  assert.equal(calls[2][1], (800 - 280) / 1440)
  assert.equal(calls[2][2], 'fit')
  props.fitMode = true
  props.nodes = [{ ...page, slideIndex: 1 }]
  await render()
  assert.ok(calls.at(-1)[1] < .2, '幻灯片仍按完整页面高度适配')
  props.nodes = [page, { id: 'image', type: 'image', source: '', x: 0, y: 0, width: 1440, height: 4000, zIndex: 1 }]
  await render()
  assert.ok(calls.at(-1)[1] < .2, '混合海报仍按完整内容适配')
})

test('agent geometry changes refit an existing poster without overriding manual views', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class { observe() {} disconnect() {} } })
  const loader = createSourceLoader({
    '@monkeyai/ui/components/dropdown-menu': {
      DropdownMenu: Passthrough, DropdownMenuTrigger: Passthrough, DropdownMenuContent: Passthrough,
      DropdownMenuItem: Passthrough, DropdownMenuSeparator: Passthrough, DropdownMenuShortcut: Passthrough,
    },
    './CanvasSettings': { CanvasSettingsButton: () => null, CanvasSettingsPanel: () => null },
  })
  const { CanvasNavigation } = loader.load(loader.source('features/design-canvas/CanvasNavigation.tsx'))
  const container = document.createElement('div')
  const viewport = document.createElement('div')
  Object.defineProperties(viewport, { clientWidth: { value: 1000 }, clientHeight: { value: 700 } })
  document.body.append(container, viewport)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    if (previous) Object.defineProperty(globalThis, 'ResizeObserver', previous)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
    dom.close()
  })
  const calls: any[] = []
  const node = { id: 'poster', type: 'image', source: '', x: 100, y: 100, width: 312, height: 312, zIndex: 0 }
  const props = {
    viewport: { current: viewport }, nodes: [node], offset: { x: 0, y: 0 }, scale: 1,
    fitMode: true, followNodeChanges: false, fitInsets: { top: 72, bottom: 316, left: 24, right: 24 },
    focusedNodeId: node.id, appearance: {}, onAppearance: () => {}, onView: (...args: any[]) => calls.push(args),
  }
  const render = async () => { await React.act(async () => root.render(React.createElement(CanvasNavigation, props))) }
  await render()
  assert.equal(calls.length, 1)
  assert.equal(calls[0][1], 1, 'the placeholder initially fits at 100%')

  props.followNodeChanges = true
  await render()
  assert.equal(calls.length, 1, 'starting the agent alone must not change the view')
  props.nodes = [{ ...node, width: 1080, height: 1440 }]
  await render()
  assert.equal(calls.length, 2, 'agent resizing the same node must invalidate the old fit')
  assert.ok(calls[1][1] < 1)
  const poster = props.nodes[0]!
  assert.ok(calls[1][0].y + (poster.y + poster.height) * calls[1][1] <= 700 - 316)

  props.nodes = [{ ...poster, x: 1400, y: -200 }]
  await render()
  assert.equal(calls.length, 3, 'agent movement must recenter the existing node')
  props.nodes = [{ ...props.nodes[0]!, source: 'result.png', zIndex: 1 }]
  props.focusedNodeId = 'other'
  await render()
  assert.equal(calls.length, 3, 'content, stacking and selection updates must not refit')

  props.followNodeChanges = false
  await render()
  props.nodes = [{ ...props.nodes[0]!, x: 1420, width: 1000 }]
  await render()
  assert.equal(calls.length, 3, 'local moves and resizes must not refit')
  props.followNodeChanges = true
  await render()
  assert.equal(calls.length, 3, 'a new agent turn must not replay local geometry changes')
  props.fitMode = false
  await render()
  props.nodes = [{ ...props.nodes[0]!, width: 2160, height: 2880 }]
  await render()
  assert.equal(calls.length, 3, 'agent changes must preserve explicit manual zoom and pan')
})

test('minimap projects every visible container at its real scale and keeps large videos navigable', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class { observe() {} disconnect() {} } })
  const loader = createSourceLoader({
    '@monkeyai/ui/components/dropdown-menu': {
      DropdownMenu: Passthrough, DropdownMenuTrigger: Passthrough, DropdownMenuContent: Passthrough,
      DropdownMenuItem: Passthrough, DropdownMenuSeparator: Passthrough, DropdownMenuShortcut: Passthrough,
    },
    './CanvasSettings': { CanvasSettingsButton: () => null, CanvasSettingsPanel: () => null },
  })
  const { CanvasNavigation } = loader.load(loader.source('features/design-canvas/CanvasNavigation.tsx'))
  const container = document.createElement('div')
  const viewport = document.createElement('div')
  Object.defineProperties(viewport, { clientWidth: { value: 1000 }, clientHeight: { value: 850 } })
  document.body.append(container, viewport)
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    if (previous) Object.defineProperty(globalThis, 'ResizeObserver', previous)
    else Reflect.deleteProperty(globalThis, 'ResizeObserver')
    dom.close()
  })
  const nodes = [
    { id: 'giant', type: 'video', source: 'assets/videos/generated.mp4', x: 8830, y: -6553, width: 40221, height: 40221, zIndex: 0 },
    { id: 'video-1', type: 'video', source: '', x: 297, y: -65, width: 244, height: 244, zIndex: 1 },
    { id: 'video-2', type: 'video', source: '', x: 606, y: -81, width: 244, height: 244, zIndex: 2 },
    { id: 'text', type: 'text', content: '小猫做饭', x: 208, y: 438, width: 360, height: 120, zIndex: 3 },
    { id: 'empty-video', type: 'video', source: '', empty: true, x: 676, y: 258, width: 376, height: 376, zIndex: 4 },
  ]
  const focused: string[] = []
  const props = {
    viewport: { current: viewport }, nodes, offset: { x: 90, y: 157 }, scale: 0.65,
    fitMode: false, appearance: {}, onAppearance: () => {}, onView: () => {},
    onFocusNode: (id: string) => { focused.push(id) },
  }
  const original = structuredClone(nodes)
  const render = async () => { await React.act(async () => root.render(React.createElement(CanvasNavigation, props))) }
  await render()
  await React.act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="小地图"]')!.click())

  const shape = (id: string) => {
    const rect = container.querySelector(`[data-minimap-node="${id}"] .design-minimap-node`)!
    return Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, Number(rect.getAttribute(key))]))
  }
  const first = shape('video-1'), second = shape('video-2'), text = shape('text'), empty = shape('empty-video')
  assert.equal(container.querySelectorAll('[data-minimap-node]').length, 5, '尺寸差异不能让节点从小地图消失')
  const beforeLocale = shape('giant')
  await React.act(async () => { await i18n.changeLanguage('ar') })
  assert.ok(container.querySelector('button[aria-label="الخريطة المصغّرة"]'))
  assert.deepEqual(shape('giant'), beforeLocale, '切换到阿拉伯语保留小地图投影')
  assert.ok(container.textContent!.includes(new Intl.NumberFormat('ar', { style: 'percent' }).format(props.scale)))
  await React.act(async () => { await i18n.changeLanguage('zh-CN') })
  const giant = shape('giant')
  const factor = first.width! / nodes[1]!.width
  assert.ok(first.width! > 0)
  assert.ok(Math.abs(giant.width! - nodes[0]!.width * factor) < 1e-8)
  assert.ok(Math.abs((second.x! - first.x!) - (nodes[2]!.x - nodes[1]!.x) * factor) < 1e-8)
  assert.ok(second.x! > first.x! + first.width!)
  assert.ok(text.x! < first.x! && text.y! > first.y! + first.height!)
  assert.ok(empty.x! > second.x! && empty.y! > second.y! + second.height!)
  assert.ok(Math.abs(first.width! / first.height! - 1) < 1e-6)

  const svg = container.querySelector<SVGSVGElement>('.design-canvas-minimap svg')!
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 176, height: 132 }) as DOMRect
  svg.setPointerCapture = () => {}
  svg.hasPointerCapture = () => false
  const pointer = (type: string, x: number, y: number) => {
    const event = new window.MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    svg.dispatchEvent(event)
  }
  await React.act(async () => {
    const x = giant.x! + giant.width! / 2, y = giant.y! + giant.height! / 2
    pointer('pointerdown', x, y)
    pointer('pointerup', x, y)
  })
  assert.deepEqual(focused, ['giant'], '已生成的大视频必须可以通过小地图找到和聚焦')
  assert.deepEqual(nodes, original, '投影不修改容器尺寸或视频引用')

  props.nodes = nodes.filter(node => node.id !== 'giant')
  await render()
  assert.equal(container.querySelectorAll('[data-minimap-node]').length, 4)
  assert.ok(shape('video-1').width! > first.width!, '总范围随真实节点变化而更新，不静默忽略大节点')

  props.nodes = nodes.map(node => node.id === 'giant' ? { ...node, x: 21, y: -65, width: 244, height: 244 } : node)
  await render()
  assert.equal(container.querySelectorAll('[data-minimap-node]').length, 5)
  assert.equal(shape('giant').width, shape('video-1').width)
  assert.ok(shape('video-1').width! > 10, '修正真实尺寸后恢复正常投影，无需隐藏任何节点')

  props.nodes = [nodes[0]!]
  await render()
  assert.equal(container.querySelectorAll('[data-minimap-node]').length, 1)
  assert.ok(shape('giant').width! > 10, '单个大容器仍应正常显示，不按绝对尺寸隐藏')
})

test('minimap renders radar waves for active nodes and highlights completed nodes', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({
    '@monkeyai/ui/components/dropdown-menu': {
      DropdownMenu: Passthrough,
      DropdownMenuTrigger: Passthrough,
      DropdownMenuContent: Passthrough,
      DropdownMenuItem: Passthrough,
      DropdownMenuSeparator: Passthrough,
      DropdownMenuShortcut: Passthrough,
    },
    './CanvasSettings': { CanvasSettingsButton: () => null, CanvasSettingsPanel: () => null },
  })
  const { CanvasNavigation } = loader.load(loader.source('features/design-canvas/CanvasNavigation.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })

  const nodes = [
    { id: 'running', type: 'html', entry: 'running/index.html', x: 0, y: 0, width: 100, height: 100, zIndex: 0 },
    { id: 'completed', type: 'html', entry: 'completed/index.html', x: 120, y: 0, width: 100, height: 100, zIndex: 1 },
    { id: 'focused', type: 'html', entry: 'focused/index.html', x: 240, y: 0, width: 100, height: 100, zIndex: 2 },
  ]
  await React.act(async () => root.render(React.createElement(CanvasNavigation, {
    viewport: { current: null }, nodes, offset: { x: 0, y: 0 }, scale: 1, fitMode: false,
    focusedNodeId: 'focused', activeNodeIds: new Set(['running']), completedNodeIds: new Set(['completed']),
    appearance: {}, onAppearance: () => {}, onView: () => {},
  })))
  await React.act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="小地图"]')!.click())

  const running = container.querySelector('[data-minimap-node="running"]')!
  assert.equal(running.getAttribute('data-minimap-state'), 'running')
  assert.equal(running.querySelectorAll('.design-minimap-node-radar').length, 1)
  assert.equal(container.querySelector('.design-canvas-minimap svg')?.getAttribute('viewBox'), '0 0 176 132')
  assert.equal(container.querySelector('[data-minimap-node="completed"]')?.getAttribute('data-minimap-state'), 'completed')
  assert.equal(container.querySelector('[data-minimap-node="focused"]')?.getAttribute('data-minimap-state'), 'focused')
})
