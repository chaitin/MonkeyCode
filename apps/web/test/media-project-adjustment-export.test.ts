/**
 * [INPUT]: 依赖源码加载器、隔离 DOM、媒体编解码与增益替身，以及统一超时约定。
 * [OUTPUT]: 验证逐帧合成、音量排程、音轨连接、混音与取消；准备前失败须直接暴露原始错误。
 * [POS]: Web 媒体工程的导出集成回归；与 export 测试共守音频输出契约。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { MediaProjectCanvasNode } from '@monkeyai/protocol'
import type { MediaProjectExportProgress, MediaProjectVideoSettings } from '../src/features/design-canvas/media-project-export.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createMediaProjectExportMock, createMediaProjectGainMock } from './helpers/media-project-export-mock.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

async function waitForPreparation(preparing: Promise<void>, pending: Promise<unknown>) {
  // -- 同时观察导出结果，前置失败不能变成永远等不到的开始信号。 --
  await Promise.race([
    preparing,
    pending.then(error => { throw error ?? new Error('导出在进入预处理前已完成') }),
  ])
}

function exportHarness(t: TestContext, { failGpu = false, empty = false, video = false, onDecode, onFrame, timeStretch }: {
  failGpu?: boolean; empty?: boolean; video?: boolean
  onDecode?(timestamp: number, inputId: number): Promise<void>
  onFrame?(timestamp: number): void | Promise<void>
  timeStretch?(): Promise<Blob>
} = {}) {
  const dom = createMarkdownDom()
  const previous = new Map<string, PropertyDescriptor | undefined>()
  const install = (name: string, value: unknown) => { if (!previous.has(name)) previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name)); Object.defineProperty(globalThis, name, { configurable: true, writable: true, value }) }
  const mock = createMediaProjectExportMock({ empty, onDecode, onFrame })
  const events = mock.events
  const progress: MediaProjectExportProgress[] = []
  const draws: number[] = []
  let compositionOptions: CanvasRenderingContext2DSettings | undefined
  const context = { save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, fillRect() {}, drawImage(source: HTMLCanvasElement) { events.push('draw'); draws.push(Number(source.dataset?.sourceTime)) }, globalAlpha: 1, fillStyle: '' }
  window.HTMLCanvasElement.prototype.getContext = ((_kind: string, options?: CanvasRenderingContext2DSettings) => { compositionOptions = options; return context }) as never
  Object.defineProperty(window.HTMLCanvasElement.prototype, 'captureStream', { value: () => { throw new Error('离线导出不能录屏') } })
  Object.defineProperties(window.HTMLImageElement.prototype, { complete: { get: () => true }, naturalWidth: { get: () => 640 }, naturalHeight: { get: () => 360 } })
  install('Image', window.Image)
  install('HTMLImageElement', window.HTMLImageElement)
  install('requestAnimationFrame', () => { throw new Error('离线导出不能依赖界面刷新率') })
  install('OfflineAudioContext', class { constructor() { throw new Error('无声工程不应创建空音轨') } })
  t.mock.method(globalThis, 'fetch', async () => new Response(new Blob(['video'])))
  const loader = createSourceLoader({
    ...(timeStretch ? { './media-project-ffmpeg': { timeStretch } } : {}),
    mediabunny: mock.bunny,
    '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/frame.png' }) }) },
    './color-grading-renderer': { ColorGradingRenderer: class {
      readonly canvas = document.createElement('canvas')
      constructor() { this.canvas.width = 640; this.canvas.height = 360 }
      render(source: HTMLCanvasElement) { if (failGpu) throw new Error('GPU frame failed'); events.push('grade'); this.canvas.dataset.sourceTime = source.dataset?.sourceTime ?? ''; return this.canvas }
      dispose() { events.push('dispose') }
    } },
  })
  const { DEFAULT_COLOR_GRADING } = loader.load(loader.source('features/design-canvas/color-grading.ts')) as any
  const { exportMediaProjectVideo, exportMediaProjectWav } = loader.load(loader.source('features/design-canvas/media-project-export.ts')) as typeof import('../src/features/design-canvas/media-project-export.ts')
  const node: MediaProjectCanvasNode = { id: 'p', type: 'media-project', projectKind: 'video', x: 0, y: 0, zIndex: 0, width: 640, height: 360, durationMs: 1000, tracks: [{ id: 'v', kind: 'video', name: '视频', clips: [{ id: 'clip', kind: video ? 'video' : 'image', source: video ? 'frame.mp4' : 'frame.png', startMs: 0, durationMs: 1000, colorGrading: { ...DEFAULT_COLOR_GRADING, brightness: 60 }, transform: { x: .5, y: .5, scaleX: .5, scaleY: 1, rotation: 0, opacity: .5, fitMode: 'contain' } }] }] }
  t.after(() => { for (const [key, value] of previous) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key) } dom.close() })
  const run = (options: NonNullable<Parameters<typeof exportMediaProjectVideo>[4]> = {}) => exportMediaProjectVideo('s', 'design', node, 'webm', { ...options, onProgress: value => progress.push(value) })
  return { run, wav: (signal?: AbortSignal) => exportMediaProjectWav('s', 'design', node, { signal }), loader, install, node, mock, events, progress, draws, context, compositionOptions: () => compositionOptions }
}

test('image export composes every adjusted frame before encoding without a dummy audio track', async t => {
  const h = exportHarness(t)
  assert.ok((await h.run()).size > 0)
  assert.deepEqual(h.compositionOptions(), { alpha: false, willReadFrequently: true })
  assert.ok(h.events.indexOf('grade') < h.events.indexOf('draw'))
  assert.ok(h.events.indexOf('draw') < h.events.indexOf('encode'))
  assert.equal(h.mock.frames.length, 30)
  assert.equal(h.mock.frames.at(-1)!.timestamp, 29 / 30)
  assert.equal(h.context.globalAlpha, .5)
  assert.ok(!h.events.includes('audio-track'))
  assert.ok(h.events.includes('dispose'))
})

test('video export draws imported subtitles after grading and before transforms and encoding', async t => {
  const h = exportHarness(t, { video: true })
  const clip = h.node.tracks[0]!.clips[0]!
  assert.equal(clip.kind, 'video')
  if (clip.kind !== 'video') return
  clip.sourceStartMs = 1_000
  clip.sourceEndMs = 2_000
  clip.subtitles = [{ id: 's', text: '周一的我', x: .5, y: .12, fontFamily: 'Arial', fontSize: 48, fontWeight: 700, color: '#ffffff', backgroundColor: '#000000', startMs: 1_200, endMs: 1_600 }]
  const subtitles: { frame: number; text: string; font: string; color: string }[] = []
  Object.assign(h.context, {
    beginPath() {}, rect() {}, clip() {}, measureText: (text: string) => ({ width: text.length * 8 }),
    fillText(text: string) { subtitles.push({ frame: h.mock.frames.length, text, font: (h.context as unknown as CanvasRenderingContext2D).font, color: h.context.fillStyle }); h.events.push('subtitle') },
  })
  assert.ok((await h.run()).size > 0)
  assert.deepEqual(subtitles.map(item => item.frame), Array.from({ length: 12 }, (_, i) => i + 6))
  assert.ok(subtitles.every(item => item.text === '周一的我' && item.font === '700 16px Arial' && item.color === '#ffffff'))
  const first = h.events.indexOf('subtitle')
  assert.ok(h.events.lastIndexOf('grade', first) < first)
  assert.ok(first < h.events.indexOf('draw', first))
  assert.ok(h.events.indexOf('draw', first) < h.events.indexOf('encode', first))
})

test('video export reports continuous overall progress across loading, rendering and encoding', async t => {
  const h = exportHarness(t)
  await h.run()
  assert.deepEqual([...new Set(h.progress.map(value => value.phase))], ['loading', 'rendering', 'encoding'])
  assert.equal(h.progress[0]!.progress, 0)
  assert.equal(h.progress.at(-1)!.progress, 1)
  for (let index = 1; index < h.progress.length; index++) assert.ok(h.progress[index]!.progress >= h.progress[index - 1]!.progress, JSON.stringify(h.progress))
  assert.ok(h.progress.filter(value => value.phase !== 'encoding').every(value => value.progress < 1))
})

test('slow video decoding never skips frames or encodes stale pixels', async t => {
  const h = exportHarness(t, { video: true, onDecode: async () => { await new Promise(resolve => setTimeout(resolve, 1)) } })
  await h.run()
  assert.equal(h.mock.frames.length, 30)
  assert.deepEqual(h.draws, h.mock.frames.map(frame => frame.timestamp))
  assert.ok(h.events.includes('decoder-close:1'))
  assert.ok(h.events.includes('input-dispose:1'))
})

test('cancellation during delayed decode disposes inputs and does not encode or report completion', async t => {
  const controller = new AbortController()
  const h = exportHarness(t, { video: true, onDecode: async () => { controller.abort(); await Promise.resolve() } })
  await assert.rejects(h.run({ signal: controller.signal }), (error: DOMException) => error.name === 'AbortError')
  assert.equal(h.mock.frames.length, 0)
  assert.ok(h.events.includes('cancel'))
  assert.ok(h.events.includes('input-dispose:1'))
  assert.ok(h.progress.every(value => value.progress < 1))
})

test('custom output dimensions and frame rate do not depend on source or display size', async t => {
  const h = exportHarness(t)
  await h.run({ settings: { width: 1280, height: 720, frameRate: 60, bitrate: 5_000_000, codec: 'vp9', audioBitrate: 128_000 } })
  assert.equal(h.mock.frames.length, 60)
  assert.ok(h.mock.frames.every(frame => frame.width === 1280 && frame.height === 720))
  assert.equal(h.mock.configs[0]!.bitrate, 5_000_000)
})

test('不足一帧的片段保留实际时长，不能让帧率元数据将其量化为零', async t => {
  const h = exportHarness(t)
  h.node.durationMs = 10
  h.node.tracks[0]!.clips[0]!.durationMs = 10
  let metadata: { frameRate?: number } | undefined
  t.mock.method(h.mock.bunny.Output.prototype, 'addVideoTrack', (...args: unknown[]) => { metadata = args[1] as typeof metadata })
  await h.run()
  assert.equal(h.mock.frames.length, 1)
  assert.equal(h.mock.frames[0]!.duration, .01)
  assert.deepEqual(metadata, {}, 'Mediabunny 的 frameRate 元数据会强制舍入 duration，10ms 会被舍入为 0')
})

test('60fps export retains the actual final frame instead of repeating the previous frame', async t => {
  const h = exportHarness(t, { video: true })
  Object.assign(h.node.tracks[0]!.clips[0]!, { sourceStartMs: 0, sourceEndMs: 1000 })
  await h.run({ settings: { width: 640, height: 360, frameRate: 60, bitrate: 5_000_000, codec: 'vp9', audioBitrate: 128_000 } })
  assert.equal(h.draws.length, 60)
  assert.equal(h.draws.at(-1), 59 / 60)
  assert.notEqual(h.draws.at(-1), h.draws.at(-2))
})

for (const kind of ['video', 'video-wav', 'audio-wav'] as const) test(`${kind} cancels preparation immediately without canceling another consumer of the shared source`, { timeout: UI_TEST_TIMEOUT }, async t => {
  const h = exportHarness(t, { video: true })
  const clip = h.node.tracks[0]!.clips[0]!
  Object.assign(clip, { reversed: true })
  if (kind === 'audio-wav') { h.node.projectKind = 'audio'; h.node.tracks[0]!.kind = 'audio'; Object.assign(clip, { kind: 'audio' }); h.install('OfflineAudioContext', class {}) }
  let finish!: (value: { url: string; trimmed: boolean; reversed: boolean }) => void, started!: () => void
  const source = new Promise<{ url: string; trimmed: boolean; reversed: boolean }>(resolve => { finish = resolve })
  const preparing = new Promise<void>(resolve => { started = resolve })
  const local = h.loader.load(h.loader.source('features/design-canvas/media-project-local-media.ts')) as typeof import('../src/features/design-canvas/media-project-local-media.ts')
  t.mock.method(local, 'resolveMediaProjectPlaybackSource', () => { started(); return source })
  t.after(() => finish({ url: 'prepared.mp4', trimmed: true, reversed: true }))
  const controller = new AbortController()
  let settled = false
  const pending = (kind === 'video' ? h.run({ signal: controller.signal }) : h.wav(controller.signal)).then(() => { settled = true; return undefined }, error => { settled = true; return error })
  await waitForPreparation(preparing, pending)
  controller.abort()
  for (let index = 0; index < 30; index++) await Promise.resolve()
  assert.ok(settled, '取消不能等待共享预处理任务结束')
  assert.equal((await pending)?.name, 'AbortError')
  assert.equal(h.mock.frames.length, 0)
  finish({ url: 'prepared.mp4', trimmed: true, reversed: true })
  assert.equal((await source).url, 'prepared.mp4', '其他预览消费者仍能取得共享结果')
})

for (const kind of ['video', 'video-wav', 'audio-wav'] as const) test(`${kind} cancels pitch-corrected audio processing before a late result can schedule audio`, { timeout: UI_TEST_TIMEOUT }, async t => {
  let finish!: (blob: Blob) => void, started!: () => void, decodeCalls = 0
  const processing = new Promise<Blob>(resolve => { finish = resolve })
  const preparing = new Promise<void>(resolve => { started = resolve })
  const h = exportHarness(t, { video: true, timeStretch: () => { started(); return processing } })
  Object.assign(h.node.tracks[0]!.clips[0]!, { speed: 2, sourceStartMs: 0, sourceEndMs: 2000 })
  if (kind === 'audio-wav') { h.node.projectKind = 'audio'; h.node.tracks[0]!.kind = 'audio'; Object.assign(h.node.tracks[0]!.clips[0]!, { kind: 'audio' }) }
  h.mock.bunny.Input.prototype.getPrimaryAudioTrack = async () => ({ getFirstTimestamp: async () => 0 }) as never
  h.install('OfflineAudioContext', class {
    destination = {}
    createGain() { return createMediaProjectGainMock() }
    async decodeAudioData() { decodeCalls++; throw new Error('取消后不能解码或调度音频') }
  })
  t.after(() => finish(new Blob(['late audio'])))
  const controller = new AbortController()
  let settled = false
  const pending = (kind === 'video' ? h.run({ signal: controller.signal }) : h.wav(controller.signal)).then(() => { settled = true; return undefined }, error => { settled = true; return error })
  await waitForPreparation(preparing, pending)
  controller.abort()
  for (let index = 0; index < 30; index++) await Promise.resolve()
  assert.ok(settled, '音高修正不能阻塞取消')
  assert.equal((await pending)?.name, 'AbortError')
  finish(new Blob(['late audio']))
  for (let index = 0; index < 30; index++) await Promise.resolve()
  assert.equal(decodeCalls, 0)
  assert.equal(h.mock.frames.length, 0)
})

test('frame rendering errors reject and release export resources', async t => {
  const h = exportHarness(t, { failGpu: true })
  await assert.rejects(h.run(), /GPU frame failed/)
  assert.equal(h.events.includes('encode'), false)
  assert.ok(h.events.includes('dispose'))
  assert.ok(h.events.includes('cancel'))
})

test('an empty encoded result is reported as an error instead of downloading a zero-byte video', async t => {
  const h = exportHarness(t, { empty: true })
  await assert.rejects(h.run(), { key: 'mediaExport.errors.noFrames' })
  assert.ok(h.progress.every(value => value.progress < 1))
  assert.ok(h.events.includes('dispose'))
})

for (const audioOnly of [false, true]) test(`${audioOnly ? '仅音频导出' : '视频导出'}保留视频原声音轨并正确裁剪解码块`, async t => {
  const h = exportHarness(t, { video: true })
  const clip = h.node.tracks[0]!.clips[0]!
  assert.ok(clip.kind !== 'text')
  Object.assign(clip, { startMs: 250, sourceStartMs: 1000, sourceEndMs: 2000, volume: .6 })
  const starts: number[][] = [], volumes: number[][] = []
  const destination = {}
  const gainNodes: ReturnType<typeof createMediaProjectGainMock>[] = []
  const rendered = { numberOfChannels: 2, sampleRate: 48_000, length: 1, getChannelData: () => new Float32Array([0]) }
  h.install('OfflineAudioContext', class {
    destination = destination
    createGain() {
      const gain = createMediaProjectGainMock((value, time) => volumes.push([value, time]))
      gainNodes.push(gain)
      return gain
    }
    createBufferSource() { return { buffer: undefined, connect() {}, start(...args: number[]) { starts.push(args) } } }
    async startRendering() { return rendered }
  })
  h.mock.bunny.Input.prototype.getPrimaryAudioTrack = async () => ({ getFirstTimestamp: async () => 0 }) as never
  Object.assign(h.mock.bunny, {
    AudioBufferSink: class { async *buffers() { for (const timestamp of [.75, 1.25, 1.75]) yield { timestamp, duration: .5, buffer: rendered } } },
    AudioBufferSource: class { async add() { h.events.push('audio-encode') } close() {} },
  })
  const result = await (audioOnly ? h.wav() : h.run())
  assert.ok(result.size > 0)
  assert.deepEqual(starts, [[.25, .25, .25], [.5, 0, .5], [1, 0, .25]])
  assert.deepEqual(volumes, [[.6, .25]])
  assert.equal(gainNodes.length, 1)
  assert.equal(gainNodes[0]!.connections.length, 1)
  assert.equal(gainNodes[0]!.connections[0], destination)
  if (audioOnly) { assert.equal(result.type, 'audio/wav'); assert.equal(h.mock.frames.length, 0) }
  else assert.ok(h.events.includes('audio-encode'))
})

test('container export reuses the fetched source and draws the watermark before every encoded frame', async t => {
  const h = exportHarness(t, { video: true })
  const clip = h.node.tracks[0]!.clips[0]!
  assert.ok(clip.kind === 'video')
  const watermark = { text: '署名', fontFamily: 'Arial', fontWeight: 'bold' as const, fontSize: 24, color: '#ffffff', opacity: .4, rotation: -20, layout: 'single' as const, position: 'center' as const, spacing: 40, shadow: false }
  const text: string[] = []
  Object.assign(h.context, { fillText(value: string) { text.push(value); h.events.push('watermark') } })
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('原视频不应重复读取') })
  assert.ok((await h.run({ sourceBlobs: new Map([[clip.source, new Blob(['original'])]]), watermark: { value: watermark, width: 640, height: 360 } })).size > 0)
  assert.equal(text.length, 30)
  assert.ok(text.every(value => value === '署名'))
  assert.ok(h.events.indexOf('watermark') < h.events.indexOf('encode'))
})

test('container export mixes original audio and clipped attached tracks once, respecting gain and mute', async t => {
  const h = exportHarness(t, { video: true })
  const { appendProjectSource, projectSourceFromNode } = h.loader.load(h.loader.source('features/design-canvas/media-project-sources.ts')) as typeof import('../src/features/design-canvas/media-project-sources.ts')
  const source = projectSourceFromNode({ id: 'v', type: 'video', x: 0, y: 0, zIndex: 0, width: 640, height: 360, source: 'assets/videos/original.mp4', durationMs: 8_000, trimStartMs: 1_500, trimEndMs: 4_500, audioTracks: [
    { id: 'music', source: 'assets/audio/music.wav', startMs: 500, sourceStartMs: 1_000, sourceEndMs: 5_000, sourceDurationMs: 6_000, volume: 1.5 },
    { id: 'voice', source: 'assets/audio/voice.wav', startMs: 3_000, sourceStartMs: 0, sourceEndMs: 3_000, sourceDurationMs: 3_000, volume: .4, muted: true },
  ] })!
  h.node.tracks = appendProjectSource([], source)
  const starts: number[][] = [], windows: number[][] = [], gains: number[][] = []
  const destination = {}
  const gainNodes: ReturnType<typeof createMediaProjectGainMock>[] = []
  const rendered = { numberOfChannels: 2, sampleRate: 48_000, length: 144_000, getChannelData: () => new Float32Array(144_000) }
  h.install('OfflineAudioContext', class {
    destination = destination
    createGain() {
      const gain = createMediaProjectGainMock((value, time) => gains.push([value, time]))
      gainNodes.push(gain)
      return gain
    }
    createBufferSource() { return { buffer: undefined, connect() {}, start(...args: number[]) { starts.push(args) } } }
    async startRendering() { return rendered }
  })
  h.mock.bunny.Input.prototype.getPrimaryAudioTrack = async () => ({ getFirstTimestamp: async () => 0 }) as never
  Object.assign(h.mock.bunny, {
    AudioBufferSink: class { async *buffers(start: number, end: number) { windows.push([start, end]); yield { timestamp: start, duration: end - start, buffer: rendered } } },
    AudioBufferSource: class { async add() { h.events.push('audio-encode') } close() {} },
  })
  assert.ok((await h.run()).size > 0)
  assert.deepEqual(windows, [[1.5, 4.5], [2, 5]])
  assert.deepEqual(gains, [[1, 0], [1.5, 0]])
  assert.equal(gainNodes.length, 2)
  for (const gain of gainNodes) {
    assert.equal(gain.connections.length, 1)
    assert.equal(gain.connections[0], destination)
  }
  assert.deepEqual(starts, [[0, 0, 3], [0, 0, 3]])
  assert.equal(h.events.filter(event => event === 'audio-encode').length, 1)
  assert.equal(h.mock.frames.length, 90)
})

test('unsupported audio encoding fails explicitly instead of producing a silent video', async t => {
  const h = exportHarness(t, { video: true })
  h.mock.bunny.Input.prototype.getPrimaryAudioTrack = async () => ({ getFirstTimestamp: async () => 0 }) as never
  h.mock.bunny.getFirstEncodableAudioCodec = async () => null as never
  h.install('OfflineAudioContext', class {
    destination = {}
    createGain() { return createMediaProjectGainMock() }
    async startRendering() { return { numberOfChannels: 2, sampleRate: 48_000 } }
  })
  Object.assign(h.mock.bunny, { AudioBufferSink: class { async *buffers() {} } })
  await assert.rejects(h.run(), { key: 'mediaExport.errors.audioEncoder' })
  assert.equal(h.mock.frames.length, 0)
  assert.ok(h.events.includes('cancel'))
})
