/**
 * [INPUT]: 读取真实桌面词表和效果面板，替换素材读取、解码与 GPU。
 * [OUTPUT]: 校验预览图、悬停重绘、资源错误与取消加载。
 * [POS]: 媒体工程效果库的异步渲染回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test, { before, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

before(async () => { await initTestI18n('zh-CN') })

type Capture = { url: string; times: number[]; options: { signal: AbortSignal; onFrame(index: number, url: string): void } }

function previewHarness(t: TestContext, holdFrames = false, failGpu = false) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const createElement = document.createElement.bind(document)
  const images: HTMLImageElement[] = []
  const captures: Capture[] = []
  const links: string[] = []
  const renders: Array<{ source: string; grading: any; extras: any }> = []
  const copied: HTMLCanvasElement[] = []
  const animations = new Map<number, FrameRequestCallback>()
  let nextId = 0, created = 0, disposed = 0
  const raf = globalThis.requestAnimationFrame, caf = globalThis.cancelAnimationFrame
  globalThis.requestAnimationFrame = callback => { animations.set(++nextId, callback); return nextId }
  globalThis.cancelAnimationFrame = id => { animations.delete(id) }
  ;(document as any).createElement = (tag: string, options?: ElementCreationOptions) => {
    const element = createElement(tag, options)
    if (tag === 'img') {
      const image = element as HTMLImageElement
      images.push(image)
      Object.defineProperties(image, {
        naturalWidth: { value: 640 }, naturalHeight: { value: 360 },
        src: { configurable: true, get: () => image.getAttribute('src') ?? '', set: (value: string) => {
          image.setAttribute('src', value)
          queueMicrotask(() => image.dispatchEvent(new window.Event('load')))
        } },
      })
    }
    return element
  }
  ;(window.HTMLCanvasElement.prototype as any).getContext = function () { return { clearRect() {}, drawImage: () => copied.push(this) } }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => ({ request: async (_method: string, params: { path: string }) => { links.push(params.path); return { url: params.path } } }) },
    './video-frame-source': { captureVideoFrames: async (url: string, times: number[], options: Capture['options']) => {
      captures.push({ url, times, options })
      if (holdFrames) await new Promise<void>(resolve => options.signal.addEventListener('abort', () => resolve(), { once: true }))
      else options.onFrame(0, `data:image/jpeg;base64,frame-${times[0]}`)
    } },
    './color-grading-renderer': { ColorGradingRenderer: class {
      canvas: HTMLCanvasElement
      constructor(canvas: HTMLCanvasElement) { if (failGpu) throw new Error('GPU 不可用'); this.canvas = canvas; this.canvas.width = 320; this.canvas.height = 180; created++ }
      render(image: HTMLImageElement, _width: number, _height: number, grading: any, _seconds: number, _maxSize: number, extras: any) {
        renders.push({ source: image.src, grading, extras }); return this.canvas
      }
      dispose() { disposed++ }
    } },
  })
  const { MediaProjectEffectsPanel } = loader.load(loader.source('features/design-canvas/MediaProjectEffectsPanel.tsx')) as { MediaProjectEffectsPanel(props: Record<string, unknown>): React.ReactNode }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const props = { sessionId: 'preview-test', designPath: 'design', disabled: false, reason: '', effects: [], onApply: () => {} }
  const render = async (extra: Record<string, unknown>) => { await React.act(async () => root.render(React.createElement(MediaProjectEffectsPanel, { ...props, ...extra }))) }
  const tick = async (now: number) => { await React.act(async () => { const callbacks = [...animations.values()]; animations.clear(); callbacks.forEach(callback => callback(now)) }) }
  t.after(async () => {
    await React.act(async () => root.unmount())
    ;(document as any).createElement = createElement
    globalThis.requestAnimationFrame = raf; globalThis.cancelAnimationFrame = caf
    dom.close()
  })
  return { container, root, render, tick, images, captures, links, renders, copied, animations, counts: () => ({ created, disposed }) }
}

const video = { id: 'clip', kind: 'video', source: 'story.mp4', startMs: 0, durationMs: 2_000, sourceStartMs: 4_000 }

test('effect cards use one decoded trimmed frame and one shared GPU renderer', async t => {
  const h = previewHarness(t)
  await h.render({ clip: video, effects: [{ kind: 'warm', intensity: .8 }] })
  assert.deepEqual(h.links, ['design/story.mp4'])
  assert.deepEqual(h.captures.map(capture => capture.times), [[4_100]])
  assert.equal(h.images[0]!.crossOrigin, 'anonymous')
  assert.equal(h.renders.length, 17)
  assert.ok(h.renders.every(render => render.source === 'data:image/jpeg;base64,frame-4100'))
  assert.equal(h.renders[3]!.grading.temperature, 80, '已应用效果卡片反映当前强度')
  assert.equal(new Set(h.copied).size, 17, '每张卡片都收到真实渲染结果')
  assert.equal(h.container.querySelectorAll('canvas:not([hidden])').length, 17)
  assert.equal(h.container.querySelector('.media-project-effect-placeholder'), null)
  assert.equal(h.counts().created, 1, '不能为17张卡片创建17个GPU上下文')
  assert.equal(h.animations.size, 0, '未悬停时不持续绘制')

  await h.render({ clip: { ...video, sourceStartMs: 8_000 } })
  assert.equal(h.captures.at(-1)!.times[0], 8_100)
  assert.equal(h.renders.at(-1)!.source, 'data:image/jpeg;base64,frame-8100')
  assert.deepEqual(h.counts(), { created: 2, disposed: 1 })
})

test('image cards load the actual source and animate only the hovered effect', async t => {
  const h = previewHarness(t)
  await h.render({ clip: { ...video, kind: 'image', source: 'scene.png' } })
  assert.equal(h.captures.length, 0)
  assert.ok(h.renders.every(render => render.source === 'design/scene.png'))
  const card = h.container.querySelector<HTMLButtonElement>('[aria-label="应用效果 亮度"]')!
  await React.act(async () => card.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true })))
  assert.equal(h.animations.size, 1)
  await h.tick(100)
  assert.equal(h.renders.at(-1)!.grading.brightness, 0)
  const count = h.renders.length
  await h.tick(1_000)
  assert.equal(h.renders.length, count + 1, '每帧只更新悬停卡片')
  assert.equal(h.renders.at(-1)!.grading.brightness, 100)
  await h.tick(1_900)
  assert.equal(h.renders.at(-1)!.grading.brightness, 0)
  await React.act(async () => card.dispatchEvent(new window.MouseEvent('mouseout', { bubbles: true })))
  assert.equal(h.animations.size, 0)
  assert.equal(h.renders.at(-17)!.grading.brightness, 50, '离开卡片后恢复静态预览')
  assert.equal(h.counts().created, 1, '悬停与离开不重建GPU上下文')
  await React.act(async () => card.focus())
  assert.equal(h.animations.size, 1, '键盘聚焦也能预览')
  await React.act(async () => h.root.unmount())
  assert.equal(h.animations.size, 0)
  assert.equal(h.counts().disposed, 1)
})

test('GPU failure is explicit rather than displaying a gradient or an empty ready canvas', async t => {
  const h = previewHarness(t, false, true)
  await h.render({ clip: { ...video, kind: 'image', source: 'scene.png' } })
  assert.equal(h.container.querySelectorAll('[data-preview-status="error"]').length, 17)
  assert.equal(h.container.querySelectorAll('canvas:not([hidden])').length, 0)
  assert.match(h.container.textContent ?? '', /预览不可用/)
})

test('searching redraws remounted cards without decoding the source again', async t => {
  const h = previewHarness(t)
  await h.render({ clip: video })
  const search = h.container.querySelector<HTMLInputElement>('[aria-label="搜索效果"]')!
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await React.act(async () => { setter.call(search, '拖影'); search.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(h.container.querySelectorAll('canvas:not([hidden])').length, 2)
  const before = h.copied.length
  await React.act(async () => { setter.call(search, ''); search.dispatchEvent(new window.Event('input', { bubbles: true })) })
  assert.equal(h.copied.length - before, 17)
  assert.equal(h.captures.length, 1)
  assert.equal(h.counts().created, 1)
})

test('switching away aborts pending capture and never shows a previous clip frame', async t => {
  const h = previewHarness(t, true)
  await h.render({ clip: video })
  assert.equal(h.container.querySelector('[data-preview-status="loading"]') !== null, true)
  await h.render({ clip: { ...video, kind: 'image', source: 'next.png' } })
  assert.equal(h.captures[0]!.options.signal.aborted, true)
  h.captures[0]!.options.onFrame(0, 'data:image/jpeg;base64,late-old-frame')
  assert.ok(h.renders.every(render => render.source === 'design/next.png'))
  await h.render({ clip: undefined })
  assert.equal(h.container.querySelectorAll('canvas:not([hidden])').length, 0)
  assert.match(h.container.textContent ?? '', /选择片段预览/)
})
