/**
 * [INPUT]: 依赖真实工程组件、桌面语言资源与隔离 DOM。
 * [OUTPUT]: 验证转场叠加期间的可见区间、帧时钟与定位。
 * [POS]: 桌面媒体工程交互回归，由宿主替身提供素材与保存结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test, { before, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import type { MediaProjectCanvasNode, MediaProjectTransitionKind } from '@monkeyai/protocol'
import { createSourceLoader, initTestI18n } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createMediaProjectExportMock } from './helpers/media-project-export-mock.ts'

before(async () => { await initTestI18n('zh-CN') })

function mediaHarness(t: TestContext) {
  const dom = createMarkdownDom()
  const previous = new Map<string, PropertyDescriptor | undefined>()
  const cleanup: Array<() => Promise<void>> = []
  const install = (name: string, value: unknown) => { previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name)); Object.defineProperty(globalThis, name, { configurable: true, writable: true, value }) }
  const frames = new Map<number, FrameRequestCallback>()
  let frame = 0
  install('HTMLMediaElement', window.HTMLMediaElement)
  install('HTMLVideoElement', window.HTMLVideoElement)
  install('HTMLImageElement', window.HTMLImageElement)
  install('Image', window.Image)
  install('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++frame, callback); return frame })
  install('cancelAnimationFrame', (id: number) => frames.delete(id))
  Object.defineProperties(window.HTMLMediaElement.prototype, { readyState: { configurable: true, get: () => 2 } })
  Object.defineProperties(window.HTMLVideoElement.prototype, { videoWidth: { get: () => 640 }, videoHeight: { get: () => 360 } })
  Object.defineProperties(window.HTMLImageElement.prototype, { complete: { get: () => true }, naturalWidth: { get: () => 640 }, naturalHeight: { get: () => 360 } })
  window.HTMLMediaElement.prototype.pause = function () {}
  window.HTMLMediaElement.prototype.play = async function () {}
  const mock = createMediaProjectExportMock()
  const loader = createSourceLoader({
    mediabunny: mock.bunny,
    '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {},
    '@/services/acp': { connect: async () => ({ request: async (_method: string, params: { path: string }) => ({ url: params.path }) }) },
    './AudioNodeContent': { AudioClipWaveform: () => null },
  })
  t.after(async () => { for (const callback of cleanup) await callback(); for (const [key, value] of previous) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key) } dom.close() })
  const tick = (time: number) => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(time)) }
  return { loader, install, frames, tick, cleanup, mock }
}

function project(kind: 'image' | 'video', transition: MediaProjectTransitionKind = 'wipe', transformed = false): MediaProjectCanvasNode {
  return { id: 'p', type: 'media-project', projectKind: 'video', x: 0, y: 0, zIndex: 0, width: 640, height: 360, durationMs: 8_000, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [
    { id: 'b', kind, source: `b.${kind === 'video' ? 'mp4' : 'png'}`, startMs: 4_000, durationMs: 4_000, sourceStartMs: 8_000, sourceEndMs: 12_000, transition: { kind: transition, durationMs: 1_000 }, ...(transformed ? { transform: { x: .5, y: .5, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, fitMode: 'contain' as const } } : {}) },
    { id: 'a', kind, source: `a.${kind === 'video' ? 'mp4' : 'png'}`, startMs: 0, durationMs: 4_000, sourceStartMs: 2_000, sourceEndMs: 6_000 },
  ] }] }
}

test('跳播到切点前后时新旧视频都可见，正确读取裁剪首尾帧且不重建解码器', async t => {
  const h = mediaHarness(t)
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const { MediaProjectNodeContent } = h.loader.load(h.loader.source('features/design-canvas/MediaProjectTools.tsx')) as { MediaProjectNodeContent(props: Record<string, unknown>): React.ReactNode }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  h.cleanup.push(async () => { await React.act(async () => root.unmount()) })
  await React.act(async () => root.render(React.createElement(MediaProjectNodeContent, { sessionId: 's', designPath: 'd', node: project('video') })))
  const outgoing = host.querySelector('video')!
  assert.match(outgoing.getAttribute('src')!, /a.mp4$/)
  const seek = async (value: number) => {
    const input = host.querySelector<HTMLInputElement>('[aria-label="媒体工程播放位置"]')!
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
    await React.act(async () => { setter.call(input, String(value)); input.dispatchEvent(new window.Event('input', { bubbles: true })) })
  }
  await seek(3_750)
  const videos = [...host.querySelectorAll('video')]
  assert.equal(videos[0], outgoing, '片段按时间排序，后片段必须合成在上层')
  const incoming = videos[1]!
  assert.equal(outgoing.currentTime, 5.75)
  assert.equal(incoming!.currentTime, 8, '切点前冻结新片段的裁剪首帧')
  const incomingLayer = incoming!.closest<HTMLElement>('.media-project-player-layer-wrap')!
  assert.equal(incomingLayer.style.visibility, '')
  assert.equal(incomingLayer.style.clipPath, 'inset(0 75% 0 0)')
  await seek(4_250)
  assert.ok(Math.abs(outgoing!.currentTime - (6 - .000001)) < 1e-9, '直接跳到后半区也要取旧片段尾帧')
  assert.equal(incoming!.currentTime, 8.25)
  assert.equal(incomingLayer.style.clipPath, 'inset(0 25% 0 0)')
  await seek(2_000)
  assert.equal(incomingLayer.style.visibility, 'hidden')
  assert.deepEqual([...host.querySelectorAll('video')], [outgoing, incoming])
})

for (const transformed of [false, true]) test(`导出擦除在切点前后正确合成两段，并从左侧裁切${transformed ? '（含片段变换）' : ''}`, async t => {
  const h = mediaHarness(t)
  const draws: Array<{ source: string; opacity: number }> = []
  const rects: number[][] = []
  const context = {
    globalAlpha: 1, fillStyle: '', save() {}, restore() {}, fillRect() {}, translate() {}, scale() {}, rotate() {}, beginPath() {}, clip() {},
    rect(...value: number[]) { rects.push(value) },
    drawImage(source: HTMLImageElement) { draws.push({ source: source.getAttribute('src')!, opacity: this.globalAlpha }) },
  }
  window.HTMLCanvasElement.prototype.getContext = (() => context) as never
  const snapshots = new Map<number, { draws: typeof draws; rects: number[][] }>()
  const mock = createMediaProjectExportMock({ onFrame: timestamp => {
    snapshots.set(timestamp, { draws: [...draws], rects: [...rects] }); draws.length = rects.length = 0
  } })
  const loader = createSourceLoader({ mediabunny: mock.bunny, '@/services/acp': { connect: async () => ({ request: async (_method: string, params: { path: string }) => ({ url: params.path }) }) } })
  const { exportMediaProjectVideo } = loader.load(loader.source('features/design-canvas/media-project-export.ts')) as typeof import('../src/features/design-canvas/media-project-export.ts')
  const blob = await exportMediaProjectVideo('s', 'd', project('image', 'wipe', transformed), 'webm', { settings: { width: 640, height: 360, frameRate: 24, bitrate: 1_000_000, codec: 'vp9', audioBitrate: 128_000 } })
  assert.deepEqual(snapshots.get(3.75)!.draws, [{ source: 'd/a.png', opacity: 1 }, { source: 'd/b.png', opacity: 1 }])
  assert.deepEqual(snapshots.get(3.75)!.rects.at(-1), [0, 0, 160, 360])
  assert.deepEqual(snapshots.get(4.25)!.draws, [{ source: 'd/a.png', opacity: 1 }, { source: 'd/b.png', opacity: 1 }])
  assert.deepEqual(snapshots.get(4.25)!.rects.at(-1), [0, 0, 480, 360])
  assert.equal(mock.frames.length, 192)
  assert.ok(blob.size > 0)
})

for (const kind of ['cross-dissolve', 'fade-black', 'fade-white', 'wipe', 'slide', 'push', 'zoom'] as const) test(`逐帧导出还原视频转场 ${kind} 的两侧取帧、透明度与变换`, async t => {
  mediaHarness(t)
  t.mock.method(globalThis, 'fetch', async () => new Response(new Blob(['video'])))
  type Draw = { id: number; sourceTime: number; opacity: number }
  const draws: Draw[] = [], rects: number[][] = [], translations: number[][] = [], scales: number[][] = [], fills: Array<{ color: string; opacity: number }> = []
  const snapshots = new Map<number, { draws: Draw[]; rects: number[][]; translations: number[][]; scales: number[][]; fills: typeof fills }>()
  const mock = createMediaProjectExportMock({ onFrame: timestamp => {
    snapshots.set(timestamp, { draws: [...draws], rects: [...rects], translations: [...translations], scales: [...scales], fills: [...fills] })
    draws.length = rects.length = translations.length = scales.length = fills.length = 0
  } })
  const stack: number[] = []
  const context = {
    globalAlpha: 1, fillStyle: '',
    save() { stack.push(this.globalAlpha) }, restore() { this.globalAlpha = stack.pop()! },
    fillRect() { fills.push({ color: this.fillStyle, opacity: this.globalAlpha }) },
    translate(...value: number[]) { translations.push(value) }, scale(...value: number[]) { scales.push(value) },
    rotate() {}, beginPath() {}, clip() {}, rect(...value: number[]) { rects.push(value) },
    drawImage(source: HTMLCanvasElement) { draws.push({ id: Number(source.dataset.inputId), sourceTime: Number(source.dataset.sourceTime), opacity: this.globalAlpha }) },
  }
  window.HTMLCanvasElement.prototype.getContext = (() => context) as never
  const loader = createSourceLoader({ mediabunny: mock.bunny, '@/services/acp': { connect: async () => ({ request: async (_method: string, params: { path: string }) => ({ url: params.path }) }) } })
  const { exportMediaProjectVideo } = loader.load(loader.source('features/design-canvas/media-project-export.ts')) as typeof import('../src/features/design-canvas/media-project-export.ts')
  const { mediaProjectTransitionRender } = loader.load(loader.source('features/design-canvas/media-project-transitions.ts')) as typeof import('../src/features/design-canvas/media-project-transitions.ts')
  const node = project('video', kind, true)
  await exportMediaProjectVideo('s', 'd', node, 'webm', { settings: { width: 640, height: 360, frameRate: 24, bitrate: 1_000_000, codec: 'vp9', audioBitrate: 128_000 } })
  for (const time of [3.75, 4.25]) {
    const snapshot = snapshots.get(time)!, clips = node.tracks[0]!.clips.filter(clip => clip.kind !== 'text').sort((a, b) => a.startMs - b.startMs)
    const render = mediaProjectTransitionRender(clips, time * 1000, node.tracks)
    const enter = render.enter(clips[1]!)!, exit = render.exit(clips[0]!)!
    assert.deepEqual(snapshot.draws.map(draw => [draw.id, draw.opacity]), [[1, 1 - exit], [2, enter.opacity]].filter(([, opacity]) => opacity! > 0))
    for (const draw of snapshot.draws) assert.ok(Math.abs(draw.sourceTime - (draw.id === 1 ? Math.min(6 - .000001, 2 + time) : Math.max(8, 8 + time - 4))) < 1e-9)
    if (kind === 'wipe') assert.deepEqual(snapshot.rects.at(-1), [0, 0, 640 * enter.wipe / 100, 360])
    if ((kind === 'slide' || kind === 'push') && enter.opacity > 0) assert.ok(snapshot.translations.some(value => Math.abs(value[0]! - (320 + enter.translateX / 100 * 640)) < 1e-9))
    if (kind === 'zoom') assert.ok(snapshot.scales.some(value => value[0] === enter.scale))
    if (render.fade) assert.deepEqual(snapshot.fills.at(-1), { color: render.fade.color, opacity: render.fade.opacity })
  }
})
