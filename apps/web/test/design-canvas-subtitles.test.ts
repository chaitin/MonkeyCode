/**
 * [INPUT]: 使用真实字幕面板、叠加画布和轨道草稿。
 * [OUTPUT]: 验证字幕样式、直接编辑、时长和清空后预览。
 * [POS]: 设计画布的视频字幕交互回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'

before(async () => { await initTestI18n('zh-CN') })

function drawingContext() {
  const text: Array<{ text: string; x: number; y: number; font: string }> = []
  const ctx: any = {
    font: '', save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, fillRect() {}, clearRect() {}, setTransform() {}, drawImage() {},
    measureText(value: string) { return { width: Array.from(value).length * Number(this.font.match(/([\d.]+)px/)?.[1] || 16) * .6 } },
    fillText(value: string, x: number, y: number) { text.push({ text: value, x, y, font: this.font }) },
  }
  return { ctx, text }
}

test('subtitle backing bitmap follows screen zoom and stays within a high-DPI pixel budget', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  window.HTMLCanvasElement.prototype.getContext = (() => drawingContext().ctx) as any
  Object.defineProperties(window.HTMLElement.prototype, { clientWidth: { configurable: true, get: () => 8192 }, clientHeight: { configurable: true, get: () => 4608 } })
  Object.defineProperties(window.HTMLVideoElement.prototype, { videoWidth: { configurable: true, get: () => 3840 }, videoHeight: { configurable: true, get: () => 2160 } })
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 })
  let screenScale = .05
  window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 8192 * screenScale, height: 4608 * screenScale } as DOMRect)
  const loader = createSourceLoader({ '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { VideoSubtitleOverlay } = loader.load(loader.source('features/design-canvas/VideoSubtitleTools.tsx'))
  const { createVideoSubtitle } = loader.load(loader.source('features/design-canvas/video-subtitles.ts'))
  const subtitles = [createVideoSubtitle()]
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  const render = () => React.createElement('div', null, React.createElement('video'), React.createElement(VideoSubtitleOverlay, { subtitles, viewScale: screenScale }))
  await React.act(async () => root.render(render()))
  const canvas = host.querySelector('canvas')!
  assert.equal(canvas.width, 819)
  assert.equal(canvas.height, 460)
  assert.equal((host.querySelector('.video-subtitle-frame') as HTMLElement).style.width, '8192px', '命中框仍保留节点布局坐标')
  screenScale = .1
  await React.act(async () => root.render(render()))
  assert.equal(canvas.width, 1638, '暂停视频也随镜头缩放重绘')
  screenScale = 4
  await React.act(async () => root.render(render()))
  assert.ok(canvas.width <= 4096 && canvas.height <= 4096)
  assert.ok(canvas.width * canvas.height <= 4_000_000)
})

test('subtitle positions and typography scale with the actual picture, wrap CJK and use half-open timing', () => {
  const loader = createSourceLoader({})
  const { createVideoSubtitle, layoutVideoSubtitle, fitSubtitleFrame, subtitleVisible } = loader.load(loader.source('features/design-canvas/video-subtitles.ts'))
  const subtitle = { ...createVideoSubtitle(), text: '欢迎使用\nMonkeyAI', startMs: 1000, endMs: 2000 }
  const { ctx } = drawingContext()
  const large = layoutVideoSubtitle(ctx, subtitle, 1920, 1080), small = layoutVideoSubtitle(ctx, subtitle, 960, 540)
  for (const key of ['x', 'y', 'width', 'height', 'fontSize', 'padding', 'lineHeight']) assert.equal(large[key], small[key] * 2, key)
  assert.deepEqual(large.lines, ['欢迎使用', 'MonkeyAI'])
  assert.deepEqual(fitSubtitleFrame(800, 800, 1920, 1080), { left: 0, top: 175, width: 800, height: 450 })
  const wrapped = layoutVideoSubtitle(ctx, { ...subtitle, text: '这是很长的一句中文字幕'.repeat(10), x: 0, y: 1 }, 200, 1080)
  assert.ok(wrapped.lines.length > 1)
  assert.equal(wrapped.x, 0)
  assert.ok(wrapped.y + wrapped.height <= 1080)
  assert.equal(subtitleVisible(subtitle, 999), false)
  assert.equal(subtitleVisible(subtitle, 1000), true)
  assert.equal(subtitleVisible(subtitle, 1999), true)
  assert.equal(subtitleVisible(subtitle, 2000), false)
  assert.equal(subtitleVisible({ ...subtitle, endMs: undefined }, 9000), true)
})

test('lightweight subtitles edit on the picture, drag correctly under zoom, preview timing and keep failures editable', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const focusCalls: Array<{ element: HTMLElement; options?: FocusOptions }> = []
  const elementPrototype = window.HTMLElement.prototype
  const originalFocus = elementPrototype.focus
  elementPrototype.focus = function (options?: FocusOptions) {
    focusCalls.push({ element: this, options })
    originalFocus.call(this, options)
  }
  t.after(() => { elementPrototype.focus = originalFocus })
  const { ctx, text } = drawingContext()
  window.HTMLCanvasElement.prototype.getContext = (() => ctx) as any
  Object.defineProperties(window.HTMLElement.prototype, { clientWidth: { configurable: true, get: () => 800 }, clientHeight: { configurable: true, get: () => 450 } })
  Object.defineProperties(window.HTMLVideoElement.prototype, { videoWidth: { configurable: true, get: () => 1600 }, videoHeight: { configurable: true, get: () => 900 } })
  window.HTMLVideoElement.prototype.pause = () => {}
  window.HTMLElement.prototype.setPointerCapture = () => {}
  const loader = createSourceLoader({ '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { VideoSubtitleOverlay, VideoSubtitlePanel } = loader.load(loader.source('features/design-canvas/VideoSubtitleTools.tsx'))
  const { VideoSubtitleTimeline } = loader.load(loader.source('features/design-canvas/VideoSubtitleTimeline.tsx'))
  const { createVideoSubtitle } = loader.load(loader.source('features/design-canvas/video-subtitles.ts'))
  const original = createVideoSubtitle()
  let latest: any[], cancelled = 0, fail = true
  let changeDraft!: (list: any[]) => void, previewTiming!: (value: boolean) => void
  const confirmed: any[] = []
  function Harness() {
    const videoRoot = React.useRef<HTMLDivElement>(null)
    const [subtitles, setSubtitles] = React.useState([original])
    const [selectedId, select] = React.useState(original.id)
    latest = subtitles; changeDraft = setSubtitles
    const [preview, setPreview] = React.useState(false)
    previewTiming = setPreview
    const editor = { subtitles, selectedId, previewTiming: preview, onPreview: setPreview, onSelect: select, onChange: setSubtitles }
    const node = { id: 'target', trimStartMs: 1000, trimEndMs: 5000 }
    return React.createElement('div', { ref: videoRoot },
      React.createElement('div', { 'data-picture': true, 'data-canvas-node': 'target' }, React.createElement('video'), React.createElement(VideoSubtitleOverlay, { subtitles, editor })),
      React.createElement(VideoSubtitlePanel, { node, editor, onClose: () => { cancelled++ } }),
      React.createElement(VideoSubtitleTimeline, { node, editor, videoRoot, onClose: () => { cancelled++ }, onConfirm: async () => { if (fail) throw new Error('保存失败'); confirmed.push(structuredClone(subtitles)) } }),
    )
  }
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Harness)))
  assert.ok(text.some(item => item.text === '输入字幕'))
  const frame = host.querySelector('.video-subtitle-frame') as HTMLElement
  frame.getBoundingClientRect = () => ({ width: 400, height: 225, left: 0, top: 0, right: 400, bottom: 225, x: 0, y: 0, toJSON() {} })
  const pointer = async (type: string, x: number, y: number) => {
    const event = new window.MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    await React.act(async () => host.querySelector('.video-subtitle-hit')!.dispatchEvent(event))
  }
  await pointer('pointerdown', 100, 100)
  await pointer('pointermove', 140, 122.5)
  await pointer('pointerup', 140, 122.5)
  assert.equal(latest![0].x, .6)
  assert.ok(Math.abs(latest![0].y - .95) < 1e-8)
  assert.equal(original.x, .5, '拖拽不能改写已保存数据')
  await React.act(async () => host.querySelector('.video-subtitle-hit')!.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })))
  const inline = host.querySelector('[aria-label="画面字幕内容"]') as HTMLTextAreaElement
  assert.ok(inline)
  assert.equal(document.activeElement, inline, '双击字幕后仍聚焦画面内编辑框')
  assert.deepEqual(focusCalls.filter(call => call.element === inline).map(call => call.options), [{ preventScroll: true }], '编辑字幕不能通过原生滚动破坏组合居中')
  const setValue = async (element: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const prototype = element instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
    await React.act(async () => { Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value); element.dispatchEvent(new window.Event('input', { bubbles: true })) })
  }
  await setValue(inline, '直接在画面编辑')
  assert.equal(latest![0].text, '直接在画面编辑')
  await React.act(async () => inline.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  assert.equal(host.querySelector('[aria-label="画面字幕内容"]'), null)
  assert.equal(cancelled, 0)
  await React.act(async () => host.querySelector('.video-subtitle-hit')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const keyboardInline = host.querySelector('[aria-label="画面字幕内容"]') as HTMLTextAreaElement
  assert.equal(document.activeElement, keyboardInline, '键盘进入编辑时也应自动聚焦')
  assert.deepEqual(focusCalls.filter(call => call.element === keyboardInline).map(call => call.options), [{ preventScroll: true }])
  await React.act(async () => keyboardInline.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await React.act(async () => (host.querySelector('[aria-label="全片显示字幕"]') as HTMLInputElement).click())
  assert.deepEqual([latest![0].startMs, latest![0].endMs], [1000, 5000])
  await setValue(host.querySelector('[aria-label="字幕开始时间"]') as HTMLInputElement, '1.2')
  assert.equal(latest![0].startMs, 2200, '编辑器时间应映射回裁剪前的原片时间')
  const apply = [...host.querySelectorAll('button')].find(item => item.textContent === '应用') as HTMLButtonElement
  await setValue(host.querySelector('[aria-label="字幕结束时间"]') as HTMLInputElement, '1')
  assert.equal(apply.disabled, true)
  await setValue(host.querySelector('[aria-label="字幕结束时间"]') as HTMLInputElement, '3')
  await React.act(async () => apply.click())
  assert.match(host.querySelector('[role=alert]')!.textContent!, /保存失败/)
  assert.ok(host.querySelector('.video-subtitle-timeline footer [role=alert]'), '保存错误跟随确认按钮显示在时间轴中')
  assert.equal((host.querySelector('[aria-label="字幕内容"]') as HTMLTextAreaElement).value, '直接在画面编辑')
  fail = false
  await React.act(async () => apply.click())
  assert.equal(confirmed.length, 1)
  await React.act(async () => changeDraft([{ ...latest![0], startMs: 1000, endMs: 2000 }]))
  text.length = 0
  await React.act(async () => previewTiming(true))
  assert.equal(text.length, 0, '时间轴预览不能强制显示当前时间之外的选中字幕')
  assert.equal(host.querySelectorAll('.video-subtitle-hit').length, 0)
  await React.act(async () => { const video = host.querySelector('video')!; video.currentTime = 1.5; video.dispatchEvent(new window.Event('seeked')) })
  assert.ok(text.some(item => item.text === '直接在画面编辑'), '时间轴定位到时段内才显示选中字幕')
  await React.act(async () => root.render(React.createElement('div', null, React.createElement('video'), React.createElement(VideoSubtitleOverlay, { subtitles: [{ ...original, startMs: 1000, endMs: 2000 }] }))))
  assert.equal(host.querySelectorAll('.video-subtitle-hit').length, 0, '非编辑态不应挡住视频播放控件')
  const video = host.querySelector('video')!
  text.length = 0
  await React.act(async () => { video.currentTime = 1; video.dispatchEvent(new window.Event('seeked')) })
  assert.ok(text.some(item => item.text === '输入字幕'))
  text.length = 0
  await React.act(async () => { video.currentTime = 2; video.dispatchEvent(new window.Event('seeked')) })
  assert.equal(text.length, 0, '结束边界不显示字幕')
})

test('subtitle export composites on source frames, keeps audio and trim and combines with grading', async t => {
  const dom = createMarkdownDom()
  t.after(() => dom.close())
  const { ctx, text } = drawingContext()
  window.HTMLCanvasElement.prototype.getContext = (() => ctx) as any
  const configurations: any[] = [], drawn: any[] = []
  let disposed = 0, invalid = false, graded = 0
  const loader = createSourceLoader({
    './color-grading-renderer': { ColorGradingRenderer: class { render() { graded++ }; dispose() {} } },
    'mediabunny': {
      ALL_FORMATS: [], QUALITY_HIGH: 99, BlobSource: class {}, BufferTarget: class { buffer?: ArrayBuffer },
      Input: class { getPrimaryVideoTrack = async () => ({ getFirstTimestamp: async () => 5 }); getPrimaryAudioTrack = async () => ({ getFirstTimestamp: async () => 5 }); dispose() { disposed++ } },
      Mp4OutputFormat: class {}, WebMOutputFormat: class {}, Output: class { options: any; constructor(options: any) { this.options = options } },
      Conversion: { init: async (options: any) => {
        configurations.push(options)
        return { isValid: !invalid, discardedTracks: invalid ? [{}] : [], execute: async () => {
          for (const originalTimestamp of [6.2, 7]) {
            const timestamp = originalTimestamp - (options.trim?.start ?? 5)
            const canvas = options.video.process({ displayWidth: 1920, displayHeight: 1080, timestamp, draw: (target: any) => assert.equal(target, ctx) })
            drawn.push(canvas)
          }
          options.output.options.target.buffer = new ArrayBuffer(8)
        } }
      } },
    },
  })
  const { exportColorGradedVideo } = loader.load(loader.source('features/design-canvas/color-grading-export.ts'))
  const { createVideoSubtitle } = loader.load(loader.source('features/design-canvas/video-subtitles.ts'))
  const { DEFAULT_COLOR_GRADING } = loader.load(loader.source('features/design-canvas/color-grading.ts'))
  const blob = new Blob([new Uint8Array([0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0])])
  const subtitle = { ...createVideoSubtitle(), text: '导出字幕', startMs: 1000, endMs: 2000 }
  const result = await exportColorGradedVideo(blob, { subtitles: [subtitle], trimStartMs: 1000, trimEndMs: 3000 })
  assert.equal(result.type, 'video/mp4')
  assert.deepEqual(configurations[0].trim, { start: 6, end: 8 })
  assert.equal(configurations[0].tracks, 'primary')
  assert.equal(configurations[0].audio?.discard, undefined)
  assert.equal(text.length, 1, '原片时间 1.2 秒显示，2 秒不显示；编码后的时间必须补回裁剪偏移')
  assert.equal(text[0].text, '导出字幕')
  assert.equal(graded, 0, '只有字幕时不需要 WebGL 调色')
  assert.equal(drawn[0].width, 1, '导出后释放临时画布')
  await exportColorGradedVideo(blob, { subtitles: [subtitle], colorGrading: { ...DEFAULT_COLOR_GRADING, exposure: 10 } })
  assert.equal(graded, 2)
  invalid = true
  await assert.rejects(exportColorGradedVideo(blob, { subtitles: [subtitle] }), { reason: 'exportCodec' })
  assert.equal(disposed, 3)
})

test('subtitle management lives on the timeline, reorders unchanged cues and deletes with synchronized parameters', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({ '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { VideoSubtitlePanel } = loader.load(loader.source('features/design-canvas/VideoSubtitleTools.tsx'))
  const { VideoSubtitleTimeline } = loader.load(loader.source('features/design-canvas/VideoSubtitleTimeline.tsx'))
  window.HTMLVideoElement.prototype.pause = () => {}
  const { createVideoSubtitle } = loader.load(loader.source('features/design-canvas/video-subtitles.ts'))
  const original = ['甲', '乙', '丙'].map((text, index) => ({ ...createVideoSubtitle(), text, startMs: index * 1000, endMs: (index + 1) * 1000 }))
  let latest: any[] = [], selected: string | undefined
  let disable!: (value: boolean) => void
  const confirmed: any[][] = []
  function Harness() {
    const videoRoot = React.useRef<HTMLDivElement>(null)
    const [subtitles, onChange] = React.useState(original)
    const [selectedId, onSelect] = React.useState<string | undefined>(original[1].id)
    const [disabled, setDisabled] = React.useState(false)
    latest = subtitles; selected = selectedId; disable = setDisabled
    const node = { id: 'target', durationMs: 6000 }, editor = { subtitles, selectedId, disabled, onChange, onSelect }
    return React.createElement('div', { ref: videoRoot },
      React.createElement('div', { 'data-canvas-node': 'target' }, React.createElement('video')),
      React.createElement(VideoSubtitleTimeline, { node, editor, videoRoot, onClose() {}, onConfirm: async () => { confirmed.push(structuredClone(subtitles)) } }),
      React.createElement(VideoSubtitlePanel, { node, editor, onClose() {} }),
    )
  }
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Harness)))
  const list = host.querySelector('[aria-label="字幕片段列表"]')!
  const panel = host.querySelector('[aria-label="字幕设置"]')!
  assert.equal(host.querySelector('[aria-label="字幕列表"]'), null, '右侧不再保留重复字幕列表')
  assert.equal(panel.querySelector('.video-subtitle-add'), null, '新增入口仅保留在时间轴')
  assert.equal(panel.querySelector('[draggable]'), null)
  assert.equal(panel.querySelector('footer'), null, '右侧只编辑参数，不提供会话确认按钮')
  const timeline = host.querySelector('[aria-label="字幕时间轴"]')!
  assert.deepEqual([...timeline.querySelectorAll('footer button')].map(item => item.textContent), ['取消', '应用'])
  assert.equal(host.querySelectorAll('.video-subtitle-track-delete').length, original.length)
  assert.equal(panel.querySelector('[title="删除字幕"]'), null, '右侧只编辑参数，不管理字幕列表')
  assert.equal((panel.querySelector('[aria-label="字幕内容"]') as HTMLTextAreaElement).value, '乙')
  const row = (id: string) => list.querySelector(`[data-reorder-item="${id}"]`)!
  const handle = (id: string) => row(id).querySelector('.video-subtitle-track-order') as HTMLButtonElement
  original.forEach((item, index) => {
    handle(item.id).getBoundingClientRect = () => ({ top: index * 34, height: 30 }) as DOMRect
    row(item.id).getBoundingClientRect = () => ({ left: 100, top: index * 34, width: 250, height: 32 }) as DOMRect
  })
  assert.equal(row(original[1].id).getAttribute('data-selected'), 'true', '选中态作用于整行而不是文字按钮')
  assert.equal(row(original[0].id).hasAttribute('data-selected'), false)
  let dragImage: { element: Element; x: number; y: number } | undefined
  const transfer = { effectAllowed: '', dropEffect: '', setData() {}, setDragImage(element: Element, x: number, y: number) { dragImage = { element, x, y } } }
  const drag = async (target: Element, type: string, clientY = 0) => React.act(async () => {
    target.dispatchEvent(Object.assign(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 110, clientY }), { dataTransfer: transfer }))
  })
  await drag(handle(original[2].id), 'dragstart', 73)
  assert.equal(dragImage?.element, row(original[2].id), '原生拖拽预览必须包含整行文字和操作，不能只显示手柄')
  assert.deepEqual([dragImage?.x, dragImage?.y], [10, 5], '拖拽预览保持鼠标在整行中的相对位置')
  await drag(row(original[0].id), 'dragover', 0)
  assert.ok(row(original[0].id).querySelector('.list-drop-indicator'))
  await drag(row(original[0].id), 'drop', 0)
  assert.deepEqual(latest, [original[2], original[0], original[1]], '排序不能改动时间、样式或字幕内容')
  assert.equal(selected, original[1].id, '移动未选中条目不改变当前选择')
  assert.deepEqual([...list.querySelectorAll('[aria-pressed]')].map(item => item.textContent), ['丙', '甲', '乙'])
  assert.deepEqual([...list.querySelectorAll('.video-subtitle-track-number')].map(item => item.textContent), ['1', '2', '3'])
  assert.match(panel.querySelector('header p')!.textContent!, /第 3 段字幕/, '排序后参数面板仍对应原先选中的字幕')
  await React.act(async () => handle(original[2].id).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true })))
  assert.deepEqual(latest, [original[0], original[2], original[1]])
  await React.act(async () => handle(original[2].id).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true })))
  assert.deepEqual(latest, [original[2], original[0], original[1]])
  await drag(handle(original[2].id), 'dragstart')
  await drag(row(original[1].id), 'dragover', 100)
  await React.act(async () => handle(original[2].id).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  await drag(row(original[1].id), 'drop', 100)
  assert.deepEqual(latest, [original[2], original[0], original[1]], '取消拖动不修改草稿')
  await drag(handle(original[2].id), 'dragstart')
  await React.act(async () => disable(true))
  assert.equal(handle(original[2].id).draggable, false)
  assert.equal((host.querySelector('[aria-label="字幕字体"]') as HTMLButtonElement).disabled, true)
  assert.equal((host.querySelector('[aria-label="字幕字重"]') as HTMLButtonElement).disabled, true)
  await drag(row(original[1].id), 'drop', 100)
  await React.act(async () => (row(original[2].id).querySelector('.video-subtitle-track-delete') as HTMLButtonElement).click())
  assert.deepEqual(latest, [original[2], original[0], original[1]], '保存或锁定时不能排序或删除')
  await React.act(async () => disable(false))
  const remove = async (id: string) => React.act(async () => (row(id).querySelector('.video-subtitle-track-delete') as HTMLButtonElement).click())
  await remove(original[2].id)
  assert.deepEqual(latest, [original[0], original[1]])
  assert.equal(selected, original[1].id, '删除未选中项不改变选择')
  await React.act(async () => (row(original[0].id).querySelector('.video-subtitle-clip-label') as HTMLButtonElement).click())
  assert.equal((panel.querySelector('[aria-label="字幕内容"]') as HTMLTextAreaElement).value, '甲', '点击时间轴字幕切换右侧参数')
  await React.act(async () => (row(original[1].id).querySelector('.video-subtitle-clip-label') as HTMLButtonElement).click())
  await remove(original[1].id)
  assert.equal(selected, original[0].id, '删除最后的选中项后选中上一条')
  await remove(original[0].id)
  assert.deepEqual(latest, [])
  assert.equal(selected, undefined, '删除最后一条字幕清空选择')
  assert.equal(host.querySelector('[aria-label="字幕内容"]'), null)
  assert.match(panel.textContent!, /点击下方时间轴「＋ 字幕」开始添加/)
  await React.act(async () => (host.querySelector('.video-subtitle-timeline-add') as HTMLButtonElement).click())
  assert.equal(latest.length, 1)
  const addedId = (latest as Array<{ id: string }>)[0].id
  assert.equal(selected, addedId)
  assert.equal((panel.querySelector('[aria-label="字幕内容"]') as HTMLTextAreaElement).value, '输入字幕', '时间轴新增后立即编辑新字幕参数')
  await remove(addedId)
  assert.equal(confirmed.length, 0, '列表操作只修改草稿，应用前不保存')
  await React.act(async () => ([...host.querySelectorAll('button')].find(item => item.textContent === '应用') as HTMLButtonElement).click())
  assert.deepEqual(confirmed, [[]], '允许应用清空后的字幕列表')
  assert.deepEqual(original.map(item => item.text), ['甲', '乙', '丙'], '不能改写原始字幕数组')
})

test('one-click subtitle removal clears every draft cue and preview, respects disabled state and allows adding again', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const { ctx } = drawingContext()
  window.HTMLCanvasElement.prototype.getContext = (() => ctx) as any
  Object.defineProperties(window.HTMLElement.prototype, { clientWidth: { configurable: true, get: () => 800 }, clientHeight: { configurable: true, get: () => 450 } })
  window.HTMLVideoElement.prototype.pause = () => {}
  const loader = createSourceLoader({ '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { VideoSubtitleOverlay, VideoSubtitlePanel } = loader.load(loader.source('features/design-canvas/VideoSubtitleTools.tsx'))
  const { createVideoSubtitle } = loader.load(loader.source('features/design-canvas/video-subtitles.ts'))
  const original = ['甲', '乙', '丙'].map(text => ({ ...createVideoSubtitle(), text }))
  const snapshot = structuredClone(original)
  let latest = original, selected: string | undefined, changeCount = 0
  let disable!: (value: boolean) => void, add!: () => void
  function Harness() {
    const [subtitles, setSubtitles] = React.useState(original)
    const [selectedId, onSelect] = React.useState<string | undefined>(original[1].id)
    const [disabled, setDisabled] = React.useState(false)
    latest = subtitles; selected = selectedId; disable = setDisabled
    add = () => { const item = createVideoSubtitle(); setSubtitles([item]); onSelect(item.id) }
    const editor = { subtitles, selectedId, disabled, onSelect, onChange: (list: any[]) => { changeCount++; setSubtitles(list) } }
    return React.createElement('div', null,
      React.createElement('div', null, React.createElement('video'), React.createElement(VideoSubtitleOverlay, { subtitles, editor })),
      React.createElement(VideoSubtitlePanel, { node: { durationMs: 6000 }, editor, onClose() {} }),
    )
  }
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Harness)))
  const clear = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '清空已添加的字幕')!
  assert.ok(clear)
  assert.equal(host.querySelectorAll('.video-subtitle-hit').length, 3)
  await React.act(async () => disable(true))
  assert.equal(clear.disabled, true, '锁定或保存期间禁止清空')
  await React.act(async () => clear.click())
  assert.equal(changeCount, 0)
  assert.deepEqual(latest, original)
  await React.act(async () => disable(false))
  await React.act(async () => clear.click())
  assert.deepEqual(latest, [])
  assert.equal(selected, undefined)
  assert.equal(host.querySelectorAll('.video-subtitle-hit').length, 0, '草稿清空后画面预览立即移除全部字幕')
  assert.equal(clear.disabled, true)
  assert.deepEqual(original, snapshot, '批量移除不能改写已保存数据')
  await React.act(async () => clear.click())
  assert.equal(changeCount, 1, '空列表不能重复清空')
  await React.act(async () => add())
  assert.equal(clear.disabled, false)
  assert.ok(host.querySelector('[aria-label="字幕内容"]'), '清空后仍可继续添加和编辑字幕')
})

test('subtitle typography uses shared select menus with labeled weights and preserves imported values', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({ '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { VideoSubtitlePanel } = loader.load(loader.source('features/design-canvas/VideoSubtitleTools.tsx'))
  const { createVideoSubtitle } = loader.load(loader.source('features/design-canvas/video-subtitles.ts'))
  const original = { ...createVideoSubtitle(), fontFamily: 'Custom Font', fontWeight: 800 }
  let latest: any, closed = 0
  function Harness() {
    const [subtitles, onChange] = React.useState([original])
    latest = subtitles[0]
    return React.createElement(VideoSubtitlePanel, { node: { durationMs: 5000 }, editor: { subtitles, selectedId: original.id, onSelect() {}, onChange }, onClose: () => { closed++ } })
  }
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Harness)))
  const font = host.querySelector('[aria-label="字幕字体"]') as HTMLButtonElement
  const weight = host.querySelector('[aria-label="字幕字重"]') as HTMLButtonElement
  assert.equal(font.dataset.slot, 'select-trigger', '字体必须使用公共 Select，不能使用系统原生下拉框')
  assert.equal(weight.dataset.slot, 'select-trigger')
  assert.match(font.className, /video-watermark-select-trigger/, '与水印设置复用相同样式')
  assert.match(font.textContent!, /Custom Font/)
  assert.match(weight.textContent!, /800/)
  const choose = async (trigger: HTMLButtonElement, text: string) => {
    await React.act(async () => trigger.click())
    const menu = document.querySelector('[data-slot="select-content"]')!
    assert.ok(menu.classList.contains('video-watermark-select-menu'))
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent === text)!
    assert.ok(option, `应有 ${text} 选项`)
    await React.act(async () => { option.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 })); option.click() })
  }
  await choose(weight, '半粗')
  assert.equal(latest.fontWeight, 600)
  assert.match(weight.textContent!, /半粗/, '关闭后显示字重名称而不是数值')
  await choose(font, 'Georgia')
  assert.equal(latest.fontFamily, 'Georgia')
  assert.equal(closed, 0, '下拉菜单交互不应关闭字幕配置')
  assert.equal(original.fontFamily, 'Custom Font')
  assert.equal(original.fontWeight, 800)
})

test('subtitle numeric fields preserve partial input, accept millisecond times and follow selection changes', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const loader = createSourceLoader({ '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {} })
  const { VideoSubtitlePanel } = loader.load(loader.source('features/design-canvas/VideoSubtitleTools.tsx'))
  const { createVideoSubtitle } = loader.load(loader.source('features/design-canvas/video-subtitles.ts'))
  const original = [
    { ...createVideoSubtitle(), fontSize: 77, startMs: 5047, endMs: 6167 },
    { ...createVideoSubtitle(), fontSize: 92, startMs: 2000, endMs: 4000 },
  ]
  let latest: any[] = [], select!: (id: string) => void, changeDraft!: (list: any[]) => void
  function Harness() {
    const [subtitles, onChange] = React.useState(original)
    const [selectedId, onSelect] = React.useState(original[0].id)
    latest = subtitles; select = onSelect; changeDraft = onChange
    return React.createElement(VideoSubtitlePanel, { node: { trimStartMs: 1000, trimEndMs: 8000 }, editor: { subtitles, selectedId, onSelect, onChange }, onClose() {} })
  }
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  t.after(async () => { await React.act(async () => root.unmount()); dom.close() })
  await React.act(async () => root.render(React.createElement(Harness)))
  const input = (label: string) => host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement
  const type = async (element: HTMLInputElement, value: string) => React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const font = input('字幕字号')
  await React.act(async () => font.focus())
  await type(font, '')
  assert.equal(font.value, '', '字号必须允许先清空再重新输入')
  assert.equal(latest[0].fontSize, 77, '清空时不能把无效值写入字幕')
  await type(font, '8')
  assert.equal(font.value, '8', '输入 80 的第一个数字不能被还原')
  assert.equal(latest[0].fontSize, 77)
  await type(font, '80')
  assert.equal(latest[0].fontSize, 80)
  await React.act(async () => font.blur())
  await React.act(async () => font.focus())
  await type(font, '5')
  await React.act(async () => font.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  assert.equal(font.value, '80', '离开输入框时未完成的非法字号恢复为最后有效值')
  const start = input('字幕开始时间'), end = input('字幕结束时间')
  await React.act(async () => start.focus())
  await type(start, '')
  assert.equal(start.value, '', '开始秒数清空后不能立即补成 0')
  assert.equal(latest[0].startMs, 5047)
  for (const value of ['4', '4.0', '4.04', '4.047']) {
    await type(start, value)
    assert.equal(start.value, value, '保留正在输入的小数文本')
  }
  assert.equal(latest[0].startMs, 5047, '三位小数精确映射回原片毫秒')
  await React.act(async () => end.focus())
  await type(end, '')
  assert.equal(end.value, '')
  assert.equal(latest[0].endMs, 6167, '输入过程中清空结束时间不应立刻改变片段')
  await type(end, '6.123')
  assert.equal(latest[0].endMs, 7123)
  assert.equal(start.checkValidity(), true, '已有毫秒时间不应被 0.1 秒步长判为无效')
  assert.equal(end.checkValidity(), true)
  await type(end, '')
  await React.act(async () => end.blur())
  assert.equal(latest[0].endMs, undefined, '清空结束时间并离开时仍允许恢复到视频结尾')
  assert.equal(end.value, '7')
  await React.act(async () => font.focus())
  await type(font, '1')
  await React.act(async () => select(original[1].id))
  assert.equal(input('字幕字号').value, '92', '切换字幕必须清理上一条的临时输入')
  assert.equal(input('字幕开始时间').value, '1')
  await React.act(async () => changeDraft(latest.map(item => item.id === original[1].id ? { ...item, startMs: 3333 } : item)))
  assert.equal(input('字幕开始时间').value, '2.333', '时间轴修改应同步到未编辑的参数输入框')
  assert.equal(original[0].fontSize, 77)
})
