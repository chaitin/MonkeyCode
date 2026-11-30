/**
 * [INPUT]: 依赖真实设计界面模块与隔离的本机宿主夹具。
 * [OUTPUT]: 验证本机设计编辑或导出的既有行为。
 * [POS]: 设计界面回归；远程路径另有独立用例。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { beforeEach, test } from 'node:test'
import { setColorField } from './helpers/color-field.ts'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

beforeEach(async () => { await initTestI18n('zh-CN') })

const require = createRequire(import.meta.url)
const React = require('react')
const { JSDOM } = require('jsdom')
const createRoot = (container: Element) => require('react-dom/client').createRoot(container)

test('HTML element editor follows the iframe click in the top layer and exposes layout properties', async () => {
  const dom = new JSDOM('<div id="shell"><div id="root"></div></div>', { pretendToBeVisual: true })
  // Element/Node 是公共 Select 的浮层定位（floating-ui）在布局阶段直接用到的全局构造器
  const previous = { window: globalThis.window, document: globalThis.document, Element: globalThis.Element, Node: globalThis.Node, HTMLElement: globalThis.HTMLElement, DOMParser: globalThis.DOMParser, OffscreenCanvas: globalThis.OffscreenCanvas, IS_REACT_ACT_ENVIRONMENT: (globalThis as any).IS_REACT_ACT_ENVIRONMENT }
  class TestOffscreenCanvas {
    width: number
    height: number
    private text = ''
    private context = {
      font: '',
      clearRect: () => { this.text = '' },
      fillText: (value: string) => { this.text = value },
      getImageData: () => {
        const font = this.context.font
        // 图标字体：任何码位都画同一个符号字形；正常字体：字形随文本变化。
        // 画布只有 8 位通道，这里把字族与字形折进一个 alpha 值。
        const iconFont = font.includes('Wingdings') || font.includes('Webdings')
        const glyph = iconFont ? 7 : [...this.text].reduce((sum, char) => sum + char.codePointAt(0)!, 0) % 97
        const family = font.includes('PingFang SC') ? 11 : font.includes('Songti SC') ? 12 : font.includes('monospace') ? 21 : 22
        return { data: new Uint8ClampedArray([0, 0, 0, (family * 37 + glyph) % 251]) }
      },
    }
    constructor(width: number, height: number) { this.width = width; this.height = height }
    getContext() { return this.context }
  }
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, Element: dom.window.Element, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement, DOMParser: dom.window.DOMParser, OffscreenCanvas: TestOffscreenCanvas, IS_REACT_ACT_ENVIRONMENT: true })
  const requests: any[] = []
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/services/design': { designCall: async (name: string, params: unknown) => { requests.push({ name, params }); return {} }, DESIGN_MEDIA_TIMEOUT_MS: 600_000 },
    '@/services/host': { windowTarget: () => undefined, host: { kind: 'electron', listFonts: async () => ['PingFang SC', '.Hidden UI Font', 'Bradley Hand', 'Songti SC', 'Wingdings', 'Webdings'] } },
    '@/shared/notify-error': { notifyError: () => {} },
  })
  const { HtmlElementEditor } = loader.load(loader.source('features/design-canvas/HtmlElementEditor.tsx'))
  const source = '<!doctype html><html><body><div><span><em>岭南</em></span></div></body></html>'
  const container = dom.window.document.getElementById('root')!
  const root = createRoot(container)
  try {
    await React.act(async () => root.render(React.createElement(HtmlElementEditor, { sessionId: 's', nodeId: 'poster', content: source, rawContent: source, onDone: () => {} })))
    const iframe = container.querySelector('iframe') as HTMLIFrameElement
    const frameDocument = iframe.contentDocument!
    frameDocument.open()
    frameDocument.write('<!doctype html><html><head></head><body style="pointer-events:none"><div data-monkeyai-element="0"><span data-monkeyai-element="1" style="pointer-events:none!important"><em data-monkeyai-element="2">岭南</em></span><input aria-label="网页容器输入框"></div></body></html>')
    frameDocument.close()
    const span = frameDocument.querySelector('span') as HTMLElement
    const frameInput = frameDocument.querySelector('input') as HTMLInputElement
    Object.defineProperty(iframe, 'clientWidth', { configurable: true, value: 400 })
    Object.defineProperty(iframe, 'clientHeight', { configurable: true, value: 300 })
    iframe.getBoundingClientRect = () => ({ x: 100, y: 80, left: 100, top: 80, right: 900, bottom: 680, width: 800, height: 600, toJSON: () => ({}) })
    Object.defineProperty(frameDocument.documentElement, 'clientWidth', { configurable: true, value: 800 })
    Object.defineProperty(span, 'offsetLeft', { configurable: true, value: 100 })
    Object.defineProperty(span, 'offsetTop', { configurable: true, value: 50 })
    span.getBoundingClientRect = () => ({ x: 100, y: 50, left: 100, top: 50, right: 200, bottom: 90, width: 100, height: 40, toJSON: () => ({}) })
    await React.act(async () => iframe.dispatchEvent(new dom.window.Event('load')))
    assert.equal(frameDocument.body.style.getPropertyValue('pointer-events'), 'auto', '编辑态应恢复穿透层根节点的指针命中')
    assert.equal(span.style.getPropertyValue('pointer-events'), 'auto', '编辑态应覆盖元素自身的 pointer-events:none')
    assert.equal(span.style.getPropertyPriority('pointer-events'), 'important')
    await React.act(async () => span.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, clientX: 50, clientY: 40 })))

    const panel = dom.window.document.body.querySelector('.html-element-editor') as HTMLElement
    assert.ok(panel, '属性面板应挂载在画布外层，避免遮挡画布元素')
    // 锚点 = iframe 左上 (100, 80) + 点击坐标 (50, 40) × 缩放 2，再加 16px 的面板间距
    assert.equal(panel.style.left, '216px', '属性面板应跟随 iframe 内的点击横坐标')
    assert.equal(panel.style.top, '176px', '属性面板应跟随 iframe 内的点击纵坐标')
    assert.match(panel.textContent ?? '', /内容/)
    assert.match(panel.textContent ?? '', /边框/)
    assert.match(panel.textContent ?? '', /内边距/)
    assert.match(panel.textContent ?? '', /外边距/)
    assert.match(panel.textContent ?? '', /布局/)

    assert.ok(panel.querySelectorAll('input[type="number"]').length >= 16, '应提供尺寸、排版、边框、间距和布局数值属性')
    let bubbledWheels = 0
    dom.window.document.getElementById('shell')!.addEventListener('wheel', () => { bubbledWheels += 1 })
    panel.dispatchEvent(new dom.window.WheelEvent('wheel', { bubbles: true, deltaY: 120 }))
    assert.equal(bubbledWheels, 0, '属性面板滚轮事件不能冒泡到画布')
    const forwarded: WheelEvent[] = []
    dom.window.document.getElementById('shell')!.addEventListener('wheel', (event: WheelEvent) => forwarded.push(event))
    const wheel = () => new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 50, clientY: 40, deltaX: 10, deltaY: 120, deltaZ: 2, deltaMode: 1, ctrlKey: true, metaKey: true, shiftKey: true, altKey: true })
    const disabledWheel = wheel()
    span.dispatchEvent(disabledWheel)
    assert.equal(forwarded.length, 0, '默认不改变海报或幻灯片的 iframe 滚动')
    assert.equal(disabledWheel.defaultPrevented, false)
    await React.act(async () => root.render(React.createElement(HtmlElementEditor, { sessionId: 's', nodeId: 'poster', content: source, rawContent: source, forwardCanvasWheel: true, onDone: () => {} })))
    const enabledWheel = wheel()
    span.dispatchEvent(enabledWheel)
    assert.equal(enabledWheel.defaultPrevented, true)
    assert.equal(forwarded.length, 1)
    assert.deepEqual([forwarded[0]!.clientX, forwarded[0]!.clientY], [200, 160], '转发坐标包含 iframe 偏移与实际缩放')
    assert.deepEqual([forwarded[0]!.deltaX, forwarded[0]!.deltaY, forwarded[0]!.deltaZ, forwarded[0]!.deltaMode], [10, 120, 2, 1])
    assert.ok(forwarded[0]!.ctrlKey && forwarded[0]!.metaKey && forwarded[0]!.shiftKey && forwarded[0]!.altKey)
    const inputWheel = wheel()
    frameInput.dispatchEvent(inputWheel)
    assert.equal(forwarded.length, 1, '网页容器内输入控件的滚轮不能转发给画布')
    assert.equal(inputWheel.defaultPrevented, false, '网页容器内输入控件保留原生滚轮行为')
    panel.dispatchEvent(wheel())
    assert.equal(forwarded.length, 1, '启用正文转发后，属性面板依然独立滚动')
    await React.act(async () => root.render(React.createElement(HtmlElementEditor, { sessionId: 's', nodeId: 'poster', content: source, rawContent: source, onDone: () => {} })))
    const resetWheel = wheel()
    span.dispatchEvent(resetWheel)
    assert.equal(forwarded.length, 1, '关闭正文转发后清理旧监听')
    assert.equal(resetWheel.defaultPrevented, false)

    await React.act(async () => panel.querySelector<HTMLButtonElement>('.html-element-editor-font-trigger')!.click())
    const fontOptions = [...panel.querySelectorAll<HTMLButtonElement>('.html-element-editor-font-option')]
    const pingFang = fontOptions.find(option => option.textContent?.includes('PingFang SC'))!
    const songti = fontOptions.find(option => option.textContent?.includes('Songti SC'))!
    assert.equal(fontOptions.some(option => option.textContent?.includes('站酷快乐体')), true, '内置海报字体应与本机字体同时显示')
    const groups = [...panel.querySelectorAll<HTMLElement>('.html-element-editor-font-group')].map(group => group.textContent)
    assert.deepEqual(groups.slice(0, 2), ['内置字体 · 支持中文', '内置字体 · 拉丁字母'], '内置字体按是否支持中文分组，中文字体在前')
    const optionLabels = fontOptions.map(option => option.textContent ?? '')
    const cjkGroupIndex = optionLabels.findIndex(label => label.includes('得意黑'))
    const latinGroupIndex = optionLabels.findIndex(label => label.includes('Bebas Neue'))
    assert.ok(cjkGroupIndex >= 0 && latinGroupIndex > cjkGroupIndex, '中文内置字体必须排在仅英文内置字体之前')
    assert.equal(optionLabels.slice(cjkGroupIndex, latinGroupIndex).some(label => label.includes('Bebas Neue')), false, '两组之间不应混入英文内置字体')
    assert.equal(fontOptions.some(option => option.textContent?.includes('.Hidden UI Font')), false, '不可直接渲染的系统隐藏字体不应出现在列表中')
    assert.equal(fontOptions.some(option => option.textContent?.includes('Wingdings')), false, '图标字体挂的是符号字形，不应进入字体列表')
    assert.equal(fontOptions.some(option => option.textContent?.includes('Webdings')), false, '图标字体不应进入字体列表')
    const bradley = fontOptions.find(option => option.textContent?.includes('Bradley Hand'))!
    assert.ok(bradley, '本机英文字体也应出现在列表中')
    assert.equal(pingFang.querySelector<HTMLElement>('span')!.textContent, '我爱 MonkeyAI 123', '中文字体应显示中英文混排预览')
    assert.equal(bradley.querySelector<HTMLElement>('span')!.textContent, 'MonkeyAI 123', '不支持中文的字体不应展示回退中文')
    assert.notEqual(pingFang.querySelector<HTMLElement>('span')!.style.getPropertyValue('--font-preview-family'), songti.querySelector<HTMLElement>('span')!.style.getPropertyValue('--font-preview-family'), '每个字体选项应使用自己的字体预览')

    await React.act(async () => songti.click())
    assert.equal(requests.length, 0, '选择字体应仅预览，不等待保存或提前落盘')
    assert.equal(span.style.getPropertyValue('font-family'), '"Songti SC"', '保存前当前元素就应显示所选字体')
    assert.equal(span.querySelector<HTMLElement>('em')!.style.getPropertyValue('font-family'), '"Songti SC"', '嵌套文字也应即时预览字体')
    await React.act(async () => {
      panel.querySelector<HTMLButtonElement>('button.is-primary')!.click()
      await Promise.resolve()
    })
    const update = requests.find(request => request.name === 'canvas_update_html')
    assert.ok(update, '保存字体后应更新 HTML')
    assert.match(update.params.content, /font-family:\s*(?:&quot;|")Songti SC(?:&quot;|")/, '保存内容应使用所选字体')
    assert.equal(span.style.getPropertyValue('font-family'), '"Songti SC"', '当前元素应立即显示所选字体')
    assert.equal(span.style.getPropertyPriority('font-family'), 'important')
    assert.equal(span.querySelector<HTMLElement>('em')!.style.getPropertyValue('font-family'), '"Songti SC"', '子文字节点不应继续覆盖所选字体')
    assert.equal(update.params.expectedContent, source, '保存必须携带实际读取的原始正文，不能只用画布版本')
    // 不重载 iframe：原监听仍在，必须读取最新的编辑器状态。
    await React.act(async () => span.querySelector('em')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
    assert.equal(dom.window.document.querySelector('[role="alert"]'), null, '自己保存后重新选元素不应误报并发冲突')
    const saveAgain = dom.window.document.querySelector('button.is-primary') as HTMLButtonElement
    assert.equal(saveAgain.disabled, false)
    await React.act(async () => saveAgain.click())
    const updates = requests.filter(request => request.name === 'canvas_update_html')
    assert.equal(updates.length, 2)
    assert.equal(updates[1].params.expectedContent, updates[0].params.content, '后续保存以刚成功保存的文件为基线')
  } finally {
    await React.act(async () => root.unmount())
    Object.assign(globalThis, previous)
    dom.window.close()
  }
})

async function editorFixture() {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true })
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { value: () => null })
  const extraGlobals = ['requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'ResizeObserver', 'HTMLInputElement', 'HTMLButtonElement', 'SVGElement', 'ShadowRoot', 'Document']
  const extraPrevious = extraGlobals.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
  dom.window.matchMedia = () => ({ matches: true, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) as any
  ;(dom.window as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  for (const name of extraGlobals) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: ['requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle'].includes(name) ? (dom.window as any)[name].bind(dom.window) : (dom.window as any)[name] })
  const previous = { window: globalThis.window, document: globalThis.document, Element: globalThis.Element, Node: globalThis.Node, HTMLElement: globalThis.HTMLElement, DOMParser: globalThis.DOMParser, IS_REACT_ACT_ENVIRONMENT: (globalThis as any).IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, Element: dom.window.Element, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement, DOMParser: dom.window.DOMParser, IS_REACT_ACT_ENVIRONMENT: true })
  const requests: any[] = []
  const errors: any[] = []
  let save: () => Promise<void> = async () => {}
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, params: unknown) => { requests.push({ name, params }); await save(); return {} }, DESIGN_MEDIA_TIMEOUT_MS: 600_000 },
    '@/services/host': { windowTarget: () => undefined, host: { kind: 'electron', listFonts: async () => [] } },
    '@/shared/notify-error': { notifyError: (error: unknown) => errors.push(error) },
    '@/shared/ui/SelectField': { SelectField: ({ label, value, options, onChange }: any) => React.createElement('select', { 'aria-label': label, value, onChange: (event: any) => onChange(event.target.value) }, options.map((option: any) => React.createElement('option', { key: option.value, value: option.value }, option.label))) },
  })
  const { HtmlElementEditor } = loader.load(loader.source('features/design-canvas/HtmlElementEditor.tsx'))
  const source = '<!doctype html><html><body><section id="layout" style="display:flex;padding:2px"><h1 id="title" style="color:rgb(10,20,30)"><em style="font-family:serif">原标题</em></h1><img id="image" src="assets/photo.png" style="object-fit:cover;width:120px"><div id="background" style="background-image:url(assets/background.png);background-size:cover"></div></section><p id="sibling">另一层</p></body></html>'
  const content = source.replace('assets/photo.png', 'data:image/png;base64,AA==').replace('assets/background.png', 'data:image/png;base64,AQ==')
  const root = createRoot(dom.window.document.getElementById('root')!)
  const render = async (overrides: Record<string, unknown> = {}) => React.act(async () => root.render(React.createElement(HtmlElementEditor, { sessionId: 's', nodeId: 'html', content, rawContent: source, onDone() {}, ...overrides })))
  await render()
  const iframe = dom.window.document.querySelector('iframe') as HTMLIFrameElement
  const frameDocument = iframe.contentDocument!
  frameDocument.open()
  frameDocument.write(iframe.srcdoc)
  frameDocument.close()
  await React.act(async () => iframe.dispatchEvent(new dom.window.Event('load')))
  const panel = () => dom.window.document.querySelector('.html-element-editor') as HTMLElement
  const element = (id: string) => frameDocument.getElementById(id) as HTMLElement
  const click = async (id: string) => React.act(async () => element(id).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })))
  const change = async (control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
    assert.ok(control, '属性控件必须存在')
    await React.act(async () => {
      const prototype = control.tagName === 'SELECT' ? dom.window.HTMLSelectElement.prototype : control.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(control, value)
      control.dispatchEvent(new dom.window.Event(control.tagName === 'SELECT' || (control as HTMLInputElement).type === 'color' ? 'change' : 'input', { bubbles: true }))
    })
  }
  const field = (group: string, label: string) => {
    const fieldset = [...panel().querySelectorAll('fieldset')].find(item => item.querySelector('legend')?.textContent === group)!
    const item = [...fieldset.querySelectorAll('label')].find(item => item.querySelector('span')?.textContent === label)!
    return item.querySelector('input') as HTMLInputElement
  }
  const select = (label: string) => panel().querySelector(`[aria-label="${label}"]`) as HTMLSelectElement
  const button = async (text: string) => React.act(async () => [...panel().querySelectorAll('button')].find(item => item.textContent === text)!.click())
  const pointer = async (type: string, target: Element, clientX: number, clientY: number) => React.act(async () => {
    const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    target.dispatchEvent(event)
  })
  return {
    dom, source, content, requests, errors, render, panel, element, click, change, field, select, button, pointer,
    setSave(handler: () => Promise<void>) { save = handler },
    async close() { await React.act(async () => root.unmount()); Object.assign(globalThis, previous); extraGlobals.forEach((name, index) => { const descriptor = extraPrevious[index]; if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name) }); dom.window.close() },
  }
}

test('dragging the HTML property header moves it off the element and keeps that spot across layers', async () => {
  const f = await editorFixture()
  try {
    await f.click('title')
    const panel = f.panel()
    assert.ok(panel.querySelector('header[title="拖动标题栏移动面板"]'), '标题栏必须是拖动把手')
    panel.getBoundingClientRect = () => ({ left: 16, top: 16, width: 380, height: 600, right: 396, bottom: 616, x: 16, y: 16, toJSON() {} }) as DOMRect
    const header = panel.querySelector('header')!
    await f.pointer('pointerdown', header, 30, 30)
    await f.pointer('pointermove', header, 200, 160)
    assert.equal(panel.style.left, '186px')
    assert.equal(panel.style.top, '146px')
    await f.pointer('pointerup', header, 200, 160)
    await f.click('sibling')
    assert.equal(f.panel().style.left, '186px', '换层后沿用用户拖到的位置')
    assert.equal(f.panel().style.top, '146px')
    await f.pointer('pointerdown', f.panel().querySelector('header')!, 100, 100)
    await f.pointer('pointermove', f.panel().querySelector('header')!, -400, -400)
    await f.pointer('pointerup', f.panel().querySelector('header')!, -400, -400)
    assert.equal(f.panel().style.left, '16px', '拖动不能把面板移出视口')
    assert.equal(f.panel().style.top, '16px')
    await f.pointer('pointerup', f.panel().querySelector('header')!, -400, -400)
    await f.pointer('pointerdown', f.panel().querySelector('header')!, 30, 30)
    await f.pointer('pointermove', f.panel().querySelector('header')!, 130, 130)
    await f.pointer('pointerup', f.panel().querySelector('header')!, 130, 130)
    assert.ok(['100px', '116px'].includes(f.panel().style.left))
    await f.button('取消')
    assert.equal(f.panel(), null)
    await f.click('title')
    assert.ok(!['100px', '116px'].includes(f.panel().style.left), '关闭后重新打开回到点击位置，不残留上次拖动')
    await f.pointer('pointerdown', f.panel().querySelector('header')!, 30, 30)
    await f.pointer('pointermove', f.panel().querySelector('header')!, 260, 210)
    await f.button('取消')
    assert.equal(f.panel(), null, '关闭按钮仍是点击而非拖动')
  } finally { await f.close() }
})

test('every HTML property previews before save, including container layout, text and spacing', async () => {
  const f = await editorFixture()
  try {
    await f.click('layout')
    const layout = f.element('layout')
    const original = layout.outerHTML
    for (const [group, label, value, property, expected] of [
      ['基础', 'X', '12', 'left', '12px'], ['基础', 'Y', '23', 'top', '23px'],
      ['基础', '宽度', '456', 'width', '456px'], ['基础', '高度', '234', 'height', '234px'],
      ['基础', '不透明度', '0.6', 'opacity', '0.6'], ['基础', '圆角', '14', 'borderRadius', '14px'],
      ['文字', '字号', '42', 'fontSize', '42px'], ['文字', '字重', '700', 'fontWeight', '700'],
      ['文字', '行高', '1.5', 'lineHeight', '1.5'], ['文字', '字距', '3', 'letterSpacing', '3px'],
      ['文字', '文字色', '#123456', 'color', 'rgb(18, 52, 86)'], ['文字', '背景色', '#abcdef', 'backgroundColor', 'rgb(171, 205, 239)'],
      ['边框', '颜色', '#654321', 'borderColor', 'rgb(101, 67, 33)'], ['边框', '宽度', '4', 'borderWidth', '4px'],
      ['布局', '间距', '18', 'gap', '18px'],
    ]) {
      if (['文字色', '背景色', '颜色'].includes(label!)) await setColorField(f.panel(), label === '颜色' ? '边框颜色' : label!, value!)
      else await f.change(f.field(group!, label!), value!)
      assert.equal((layout.style as any)[property!], expected, `${group}/${label} 必须在保存前生效`)
    }
    for (const [label, value, property] of [
      ['边框样式', 'dashed', 'borderStyle'], ['类型', 'grid', 'display'], ['方向', 'column', 'flexDirection'],
      ['分布', 'space-between', 'justifyContent'], ['对齐', 'center', 'alignItems'],
    ]) {
      await f.change(f.select(label!), value!)
      assert.equal((layout.style as any)[property!], value, `${label} 必须在保存前生效`)
    }
    for (const [group, prefix] of [['内边距', 'padding'], ['外边距', 'margin']]) {
      for (const [index, side] of ['上', '右', '下', '左'].entries()) await f.change(f.field(group!, side), String(index + 5))
      assert.equal((layout.style as any)[prefix!], '5px 6px 7px 8px')
    }
    assert.equal(f.requests.length, 0, '所有参数预览都不能触发持久化或媒体生成')
    await f.button('取消')
    assert.equal(layout.outerHTML, original.replace(' data-monkeyai-selected="true"', ''), '取消完整恢复容器及嵌套样式')

    await f.click('title')
    const title = f.element('title')
    const html = title.innerHTML
    await f.change(f.panel().querySelector('textarea')!, '<strong>即时内容</strong>')
    assert.equal(title.textContent, '即时内容', '任意 HTML 内容立即预览')
    await f.change(f.field('文字', '字号'), '80')
    assert.equal(title.querySelector('strong')!.textContent, '即时内容', '后续参数调整保留当前内容')
    await f.click('title')
    assert.equal(title.textContent, '即时内容', '重复选择当前层不能丢弃草稿')
    await f.button('取消')
    assert.equal(title.innerHTML, html, '取消恢复原始嵌套 HTML')
    assert.equal(title.style.fontSize, '')
  } finally { await f.close() }
})

test('HTML image and background layers preview fitting and restore when closed or switched', async () => {
  const f = await editorFixture()
  try {
    for (const [id, property, label] of [['image', 'objectFit', '图片属性'], ['background', 'backgroundSize', '背景图片属性']]) {
      await f.click(id!)
      const element = f.element(id!)
      assert.equal(f.panel().getAttribute('aria-label'), label)
      const original = element.getAttribute('style')
      for (const fit of ['contain', 'fill', 'cover']) {
        await f.change(f.select('填充方式'), fit)
        assert.equal((element.style as any)[property!], id === 'background' && fit === 'fill' ? '100% 100%' : fit)
      }
      await f.change(f.field('基础', '不透明度'), '0.25')
      await f.change(f.field('基础', '宽度'), '321')
      assert.equal(element.style.opacity, '0.25')
      assert.equal(element.style.width, '321px')
      await f.click('sibling')
      assert.equal(element.getAttribute('style'), original, '切换到其他层应撤回上层未保存预览')
      assert.equal(f.requests.length, 0)
    }

    await f.click('layout')
    await React.act(async () => f.panel().querySelector<HTMLButtonElement>('.html-element-editor-font-trigger')!.click())
    await React.act(async () => f.panel().querySelector<HTMLButtonElement>('.html-element-editor-font-option')!.click())
    assert.equal(f.element('title').style.getPropertyPriority('font-family'), 'important')
    await f.click('title')
    assert.equal(f.element('title').style.fontFamily, '', '选择子层前需撤回祖先预览，不能把临时字体当作子层原值')
    assert.ok(f.element('title').hasAttribute('data-monkeyai-selected'), '祖先回滚替换子节点后，应选择文档中的真实子节点')
    await f.change(f.field('基础', '宽度'), '432')
    assert.equal(f.element('title').style.width, '432px')
    await React.act(async () => f.panel().querySelector<HTMLButtonElement>('[aria-label="关闭属性编辑"]')!.click())
    assert.equal(f.element('title').style.width, '', '关闭面板也需撤回预览')
    assert.equal(f.panel(), null)
    await f.click('title')
    await f.click('layout')
    await f.change(f.field('文字', '字号'), '55')
    await f.button('取消')
    assert.equal(f.element('layout').querySelector('[data-monkeyai-selected]'), null, '祖先快照不能复活先前子层的选中描边')
  } finally { await f.close() }
})

test('saving HTML commits the preview, preserves source assets and keeps descendant indices usable', async () => {
  const f = await editorFixture()
  try {
    await f.click('title')
    await f.change(f.panel().querySelector('textarea')!, '<strong id="new-child">新内容</strong><small>新增层</small>')
    await f.change(f.field('文字', '字号'), '64')
    await f.button('保存')
    assert.equal(f.requests.length, 1)
    const update = f.requests[0]
    assert.equal(update.params.expectedContent, f.source)
    assert.match(update.params.content, /font-size: 64px/)
    assert.match(update.params.content, /src="assets\/photo.png"/)
    assert.match(update.params.content, /url\(assets\/background.png\)/)
    assert.doesNotMatch(update.params.content, /data-monkeyai-|data:image/)
    await f.change(f.field('文字', '字号'), '90')
    await f.button('取消')
    assert.equal(f.element('title').style.fontSize, '64px', '取消只能回退到最近一次成功保存')
    assert.equal(f.element('new-child').textContent, '新内容')
    await f.click('new-child')
    await f.change(f.field('基础', '宽度'), '222')
    await f.button('保存')
    const saved = new DOMParser().parseFromString(f.requests[1].params.content, 'text/html')
    assert.equal(saved.getElementById('new-child')!.style.width, '222px', '新增后代可以单独编辑并保存到正确层')
    assert.equal(f.requests[1].params.expectedContent, update.params.content)
    await f.click('image')
    await f.button('删除')
    assert.equal(f.element('image'), null)
    await f.click('background')
    await f.change(f.select('填充方式'), 'contain')
    await f.button('保存')
    const afterDelete = new DOMParser().parseFromString(f.requests.at(-1).params.content, 'text/html')
    assert.equal(afterDelete.getElementById('background')!.style.backgroundSize, 'contain', '删除前层后索引仍须正确')
  } finally { await f.close() }
})

test('HTML preview survives save failure and respects in-flight saves, locks and source conflicts', async () => {
  const f = await editorFixture()
  try {
    await f.click('image')
    const original = f.element('image').style.width
    await f.change(f.field('基础', '宽度'), '300')
    f.setSave(async () => { throw new Error('save_failed') })
    await f.button('保存')
    assert.equal(f.errors.length, 1)
    assert.equal(f.element('image').style.width, '300px', '保存失败保留当前预览，允许重试或取消')
    await f.button('取消')
    assert.equal(f.element('image').style.width, original, '失败不改变取消的恢复基线')
    await f.click('image')
    await f.change(f.field('基础', '宽度'), '400')
    let resolveSave!: () => void
    f.setSave(() => new Promise(resolve => { resolveSave = resolve }))
    await f.button('保存')
    assert.equal(f.panel().querySelector('.html-element-editor-scroll')!.hasAttribute('inert'), true)
    await f.change(f.field('基础', '宽度'), '500')
    await f.click('sibling')
    assert.equal(f.element('image').style.width, '400px', '保存等待期间不能被后续输入或选择打断')
    assert.equal(f.panel().getAttribute('aria-label'), '图片属性')
    await React.act(async () => resolveSave())
    await f.change(f.field('基础', '宽度'), '450')
    await f.button('取消')
    assert.equal(f.element('image').style.width, '400px')

    await f.click('sibling')
    await f.change(f.field('文字', '字号'), '40')
    await f.render({ disabled: true })
    assert.equal(f.element('sibling').style.fontSize, '40px', '锁定期间保留已有草稿')
    assert.equal(f.panel().querySelector<HTMLButtonElement>('.is-primary')!.disabled, true)
    const calls = f.requests.length
    await f.button('保存')
    assert.equal(f.requests.length, calls, '锁定期间不写入')
    await f.render({ rawContent: f.source + '\n<!-- external edit -->' })
    assert.ok(f.panel().querySelector('[role="alert"]'))
    await f.change(f.field('文字', '字号'), '60')
    assert.equal(f.element('sibling').style.fontSize, '40px', '冲突后不能向可能更新的文档继续套用旧草稿')
    await f.button('保存')
    assert.equal(f.requests.length, calls)
    await f.button('取消')
    assert.equal(f.element('sibling').style.fontSize, '')
  } finally { await f.close() }
})
