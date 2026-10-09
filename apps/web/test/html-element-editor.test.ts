import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createSourceLoader } from './helpers/load-source.ts'

const require = createRequire(import.meta.url)
const React = require('react')
const { JSDOM } = require('jsdom')
const { createRoot } = require('react-dom/client')

test('HTML element editor follows the iframe click in the top layer and exposes layout properties', async () => {
  const dom = new JSDOM('<div id="shell"><div id="root"></div></div>', { pretendToBeVisual: true })
  const previous = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, DOMParser: globalThis.DOMParser, OffscreenCanvas: globalThis.OffscreenCanvas, IS_REACT_ACT_ENVIRONMENT: (globalThis as any).IS_REACT_ACT_ENVIRONMENT }
  class TestOffscreenCanvas {
    width: number
    height: number
    private context = {
      font: '',
      clearRect: () => {},
      fillText: () => {},
      getImageData: () => {
        const font = this.context.font
        const value = font.includes('PingFang SC') ? 11 : font.includes('Songti SC') ? 12 : font.includes('monospace') ? 21 : 22
        return { data: new Uint8ClampedArray([0, 0, 0, value]) }
      },
    }
    constructor(width: number, height: number) { this.width = width; this.height = height }
    getContext() { return this.context }
  }
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, DOMParser: dom.window.DOMParser, OffscreenCanvas: TestOffscreenCanvas, IS_REACT_ACT_ENVIRONMENT: true })
  const requests: any[] = []
  const loader = createSourceLoader({
    '@/services/design': { designCall: async (name: string, params: unknown) => { requests.push({ name, params }); return {} }, DESIGN_MEDIA_TIMEOUT_MS: 600_000 },
    '@/services/host': { host: { kind: 'electron', listFonts: async () => ['PingFang SC', '.Hidden UI Font', 'Bradley Hand', 'Songti SC'] } },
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
    frameDocument.write('<!doctype html><html><head></head><body style="pointer-events:none"><div data-monkeyai-element="0"><span data-monkeyai-element="1" style="pointer-events:none!important"><em data-monkeyai-element="2">岭南</em></span></div></body></html>')
    frameDocument.close()
    const span = frameDocument.querySelector('span') as HTMLElement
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

    await React.act(async () => panel.querySelector<HTMLButtonElement>('.html-element-editor-font-trigger')!.click())
    const fontOptions = [...panel.querySelectorAll<HTMLButtonElement>('.html-element-editor-font-option')]
    const pingFang = fontOptions.find(option => option.textContent?.includes('PingFang SC'))!
    const songti = fontOptions.find(option => option.textContent?.includes('Songti SC'))!
    assert.equal(fontOptions.some(option => option.textContent?.includes('站酷快乐体')), true, '内置海报字体应与本机字体同时显示')
    assert.equal(fontOptions.some(option => option.textContent?.includes('.Hidden UI Font')), false, '不可直接渲染的系统隐藏字体不应出现在列表中')
    const bradley = fontOptions.find(option => option.textContent?.includes('Bradley Hand'))!
    assert.ok(bradley, '本机英文字体也应出现在列表中')
    assert.equal(pingFang.querySelector<HTMLElement>('span')!.textContent, '我爱 MonkeyAI 123', '中文字体应显示中英文混排预览')
    assert.equal(bradley.querySelector<HTMLElement>('span')!.textContent, 'MonkeyAI 123', '不支持中文的字体不应展示回退中文')
    assert.notEqual(pingFang.querySelector<HTMLElement>('span')!.style.getPropertyValue('--font-preview-family'), songti.querySelector<HTMLElement>('span')!.style.getPropertyValue('--font-preview-family'), '每个字体选项应使用自己的字体预览')

    await React.act(async () => songti.click())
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
  } finally {
    await React.act(async () => root.unmount())
    Object.assign(globalThis, previous)
    dom.window.close()
  }
})
