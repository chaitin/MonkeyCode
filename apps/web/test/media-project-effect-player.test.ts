import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { VideoColorGrading } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

function playerHarness(t: TestContext) {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const videoType = Object.getOwnPropertyDescriptor(globalThis, 'HTMLVideoElement')
  Object.defineProperty(globalThis, 'HTMLVideoElement', { configurable: true, value: window.HTMLVideoElement })
  let readyState = 2, created = 0, disposed = 0, resolveUrl!: (value: { url: string }) => void
  const renders: Array<{ source: HTMLVideoElement | HTMLImageElement; brightness: number; extras?: Record<string, number> }> = []
  const frames = new Map<number, FrameRequestCallback>()
  let frameId = 0
  const raf = globalThis.requestAnimationFrame, caf = globalThis.cancelAnimationFrame
  globalThis.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId }
  globalThis.cancelAnimationFrame = id => { frames.delete(id) }
  Object.defineProperties(window.HTMLVideoElement.prototype, {
    readyState: { configurable: true, get: () => readyState },
    videoWidth: { configurable: true, get: () => 640 }, videoHeight: { configurable: true, get: () => 360 },
  })
  window.HTMLMediaElement.prototype.pause = () => {}
  window.HTMLMediaElement.prototype.play = async () => {}
  const loader = createSourceLoader({
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/services/acp': { connect: async () => ({ request: () => new Promise<{ url: string }>(resolve => { resolveUrl = resolve }) }) },
    './AudioNodeContent': { AudioClipWaveform: () => null },
    './color-grading-renderer': { ColorGradingRenderer: class {
      constructor() { created++ }
      render(source: HTMLVideoElement | HTMLImageElement, _width: number, _height: number, grading: { brightness: number }, _time: number, _maxSize: number, extras?: Record<string, number>) { renders.push({ source, brightness: grading.brightness, extras }) }
      dispose() { disposed++ }
    } },
  })
  const { MediaProjectNodeContent } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as { MediaProjectNodeContent(props: Record<string, unknown>): React.ReactNode }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  t.after(async () => {
    await React.act(async () => root.unmount())
    globalThis.requestAnimationFrame = raf; globalThis.cancelAnimationFrame = caf
    if (videoType) Object.defineProperty(globalThis, 'HTMLVideoElement', videoType)
    else Reflect.deleteProperty(globalThis, 'HTMLVideoElement')
    dom.close()
  })
  const render = async (effects: Array<{ kind: string; intensity: number; params?: Record<string, number>; enabled?: boolean }>,  source = 'one.mp4', kind = 'video', colorGrading?: VideoColorGrading) => {
    const node = { id: 'project', type: 'media-project', projectKind: 'video', width: 640, height: 360, durationMs: 3_000, tracks: [{ id: 'track', kind: 'video', name: '视频', clips: [{ id: 'clip', kind, source, startMs: 0, durationMs: 3_000, effects, colorGrading }] }] }
    await React.act(async () => root.render(React.createElement(MediaProjectNodeContent, { sessionId: 'test', designPath: 'design', node })))
  }
  const load = async () => { await React.act(async () => resolveUrl({ url: 'https://media.example/video.mp4' })) }
  const tick = async () => { await React.act(async () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(100)) }) }
  return { host, root, render, load, tick, renders, counts: () => ({ created, disposed }), setReadyState: (value: number) => { readyState = value } }
}

const brightness = [{ kind: 'brightness', intensity: .5 }]

test('opening a clip with brightness initializes GPU rendering after its URL arrives', async t => {
  const h = playerHarness(t)
  await h.render(brightness)
  assert.equal(h.counts().created, 0)
  await h.load()
  assert.equal(h.counts().created, 1, '异步地址到达、canvas挂载后必须初始化着色器')
  await h.tick()
  assert.equal(h.renders.length, 1)
  assert.equal(h.renders[0]!.brightness, 50)
  assert.equal(h.renders[0]!.source, h.host.querySelector('video'))
})

test('applying brightness preserves the decoder and uses CORS-enabled video frames', async t => {
  const h = playerHarness(t)
  await h.render([])
  await h.load()
  const video = h.host.querySelector('video')!
  assert.equal(video.crossOrigin, 'anonymous', '普通播放也需提前声明CORS，之后添加效果才能读取像素')
  await h.render(brightness)
  assert.equal(h.host.querySelector('video'), video, '应用效果不重建已经加载好的视频')
  await h.tick()
  assert.equal(h.renders.at(-1)!.brightness, 50)
  await h.render([])
  assert.equal(h.host.querySelector('canvas'), null)
  assert.equal(h.counts().disposed, 1)
})

test('GPU preview waits for decoded data even when video dimensions are already known', async t => {
  const h = playerHarness(t)
  await h.render([])
  await h.load()
  h.setReadyState(1)
  await h.render(brightness)
  await h.tick()
  assert.equal(h.renders.length, 0, '只有元数据时不能上传空视频帧，否则绘制循环会被异常中断')
  h.setReadyState(2)
  await h.tick()
  assert.equal(h.renders.length, 1)
})

test('image effects also initialize after loading and declare pixel-read permission', async t => {
  const h = playerHarness(t)
  Object.defineProperties(window.HTMLImageElement.prototype, {
    naturalWidth: { configurable: true, get: () => 640 }, naturalHeight: { configurable: true, get: () => 360 },
  })
  await h.render(brightness, 'scene.png', 'image')
  await h.load()
  const image = h.host.querySelector('img')!
  Object.defineProperty(image, 'complete', { value: true })
  assert.equal(image.crossOrigin, 'anonymous')
  await h.tick()
  assert.equal(h.renders.at(-1)!.source, image)
  assert.equal(h.renders.at(-1)!.brightness, 50)
})

test('paused color and effect adjustments redraw on the next frame without restarting the decoder', async t => {
  const h = playerHarness(t)
  const loader = createSourceLoader({})
  const { DEFAULT_COLOR_GRADING } = loader.load(loader.source('features/design-canvas/color-grading.ts')) as { DEFAULT_COLOR_GRADING: VideoColorGrading }
  await h.render([])
  await h.load()
  const video = h.host.querySelector('video')!
  await h.render([], 'one.mp4', 'video', { ...DEFAULT_COLOR_GRADING, brightness: -50 })
  await h.tick()
  assert.equal(h.renders.at(-1)!.brightness, -50)
  await h.render([{ kind: 'brightness', intensity: .2 }], 'one.mp4', 'video', { ...DEFAULT_COLOR_GRADING, brightness: -50 })
  await h.tick()
  assert.equal(h.renders.at(-1)!.brightness, -30)
  assert.equal(h.host.querySelector('video'), video)
  assert.equal(video.paused, true, '暂停状态也必须实时重绘')
  assert.deepEqual(h.counts(), { created: 1, disposed: 0 }, '改变数值复用GPU上下文')
  await h.render([])
  assert.equal(h.host.querySelector('canvas'), null, '重置回原图')
})

test('paused dedicated effect parameters redraw immediately and disabling preserves the original decoder', async t => {
  const h = playerHarness(t)
  await h.render([{ kind: 'motion-blur', intensity: 1, params: { angle: 0, distance: 20 } }])
  await h.load()
  await h.tick()
  const video = h.host.querySelector('video')!
  assert.equal(h.renders.at(-1)!.extras!.fxMotionAngle, 0)
  await h.render([{ kind: 'motion-blur', intensity: 1, params: { angle: 90, distance: 40 } }])
  await h.tick()
  assert.equal(h.renders.at(-1)!.extras!.fxMotionAngle, Math.PI / 2)
  assert.equal(h.renders.at(-1)!.extras!.fxMotionDistance, 40)
  assert.equal(video.paused, true)
  await h.render([{ kind: 'motion-blur', intensity: 1, params: { angle: 90, distance: 40 }, enabled: false }])
  assert.equal(h.host.querySelector('canvas'), null)
  assert.equal(h.host.querySelector('video'), video)
  assert.deepEqual(h.counts(), { created: 1, disposed: 1 })
})

test('changing the media source restarts the effect renderer after the next URL resolves', async t => {
  const h = playerHarness(t)
  await h.render(brightness)
  await h.load()
  await h.tick()
  await h.render(brightness, 'two.mp4')
  await h.load()
  await h.tick()
  assert.ok(h.renders.length >= 2)
  assert.equal(h.counts().created - h.counts().disposed, 1)
  await React.act(async () => h.root.unmount())
  assert.equal(h.counts().created, h.counts().disposed)
})
