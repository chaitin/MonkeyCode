import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as React from 'react'
import { createSourceLoader } from './helpers/load-source.ts'
import { createMarkdownDom } from './helpers/markdown-dom.ts'

const loader = createSourceLoader({})
const { MEDIA_PROJECT_FILMSTRIP_MIN_TILE_PX, mediaProjectFilmstripPlan } = loader.load(loader.source('features/design-canvas/media-project-filmstrip.ts')) as {
  MEDIA_PROJECT_FILMSTRIP_MIN_TILE_PX: number
  mediaProjectFilmstripPlan(clip: { durationMs: number; sourceStartMs?: number }, widthPx: number, minTilePx?: number): { count: number; timesMs: number[] }
}
const { captureVideoFrames } = loader.load(loader.source('features/design-canvas/video-frame-source.ts')) as {
  captureVideoFrames(url: string, timesMs: number[], options?: { maxEdge?: number; onFrame?(index: number, dataUrl: string): void; signal?: AbortSignal }): Promise<void>
}

test('filmstrips sample one frame per second while a frame still has room to be read', () => {
  assert.deepEqual(mediaProjectFilmstripPlan({ durationMs: 4_000, sourceStartMs: 100 }, 120), { count: 4, timesMs: [100, 1_100, 2_100, 3_100] }, '4 秒的片段铺 4 格，取样点从片段自己的素材入点起算')
  assert.deepEqual(mediaProjectFilmstripPlan({ durationMs: 4_500 }, 320), { count: 5, timesMs: [0, 900, 1_800, 2_700, 3_600] }, '取样点均匀铺满片段，最后一格不会越出片段')
  assert.deepEqual(mediaProjectFilmstripPlan({ durationMs: 20_000 }, 520).timesMs, [0, 1_000, 2_000, 3_000, 4_000, 5_000, 6_000, 7_000, 8_000, 9_000, 10_000, 11_000, 12_000, 13_000, 14_000, 15_000, 16_000, 17_000, 18_000, 19_000], '拉长的片段仍是每秒一帧')
  assert.notDeepEqual(mediaProjectFilmstripPlan({ durationMs: 4_000, sourceStartMs: 0 }, 320).timesMs, mediaProjectFilmstripPlan({ durationMs: 4_000, sourceStartMs: 4_000 }, 320).timesMs, '同一素材切开的两段时长相同也要按各自的素材入点取帧')
})

test('long clips in a narrow slot trade frame density for legibility instead of squeezing hairline tiles', () => {
  assert.deepEqual(mediaProjectFilmstripPlan({ durationMs: 30_000 }, 64), { count: 2, timesMs: [0, 15_000] }, '装不下每秒一帧时按秒级阶梯拉长步长')
  assert.equal(mediaProjectFilmstripPlan({ durationMs: 8_000 }, 20).count, 1, '极窄片段只留一帧，不当成一排色块')
  assert.deepEqual(mediaProjectFilmstripPlan({ durationMs: 8_000 }, 0).timesMs, [0, 1_000, 2_000, 3_000, 4_000, 5_000, 6_000, 7_000], '还没量到宽度时按兜底宽度排帧')
  assert.equal(mediaProjectFilmstripPlan({ durationMs: 4_000 }, MEDIA_PROJECT_FILMSTRIP_MIN_TILE_PX * 4).timesMs.length, 4, '每格刚好放得下最窄格宽时保住每秒一帧')
  // 缩放只是同一档里的宽度变化：同一档内排帧结果一致，已取到的帧可以直接复用。
  assert.deepEqual(mediaProjectFilmstripPlan({ durationMs: 4_000 }, 320).timesMs, mediaProjectFilmstripPlan({ durationMs: 4_000 }, 1_280).timesMs)
})

test('filmstrip capture seeks once per frame and hands each frame over as it arrives', async () => {
  const dom = createMarkdownDom()
  const originalCreateElement = document.createElement.bind(document)
  const seeks: number[] = []
  let released = 0
  const video: any = {
    crossOrigin: '', muted: false, preload: '', readyState: 2, duration: 10, videoWidth: 1920, videoHeight: 1080,
    onloadedmetadata: null, onseeked: null, onerror: null,
    set src(_value: string) { queueMicrotask(() => this.onloadedmetadata?.()) },
    removeAttribute: () => {}, load: () => { released++ },
  }
  Object.defineProperty(video, 'currentTime', { get: () => seeks.at(-1) ?? 0, set(value: number) { seeks.push(value); queueMicrotask(() => video.onseeked?.()) } })
  const canvas: any = {
    width: 0, height: 0,
    getContext: () => ({ drawImage: () => {} }),
    toDataURL: (_type: string, quality: number) => `data:image/jpeg;base64,frame-${canvas.width}x${canvas.height}@${quality}`,
  }
  ;(document as any).createElement = (tag: string) => tag === 'video' ? video : tag === 'canvas' ? canvas : originalCreateElement(tag)
  try {
    const frames: Array<{ index: number; dataUrl: string }> = []
    await captureVideoFrames('https://media.example/story.mp4', [100, 1_100, 9_500, 20_000], { onFrame: (index, dataUrl) => frames.push({ index, dataUrl }) })
    assert.equal(video.crossOrigin, 'anonymous', '取帧要读像素，必须先声明 CORS')
    assert.deepEqual(seeks, [0.1, 1.1, 9.5, 9.95], '按每秒一帧定位，超出原片的时间取尾帧而不是黑帧')
    assert.deepEqual(frames.map(frame => frame.index), [0, 1, 2, 3], '每取到一帧就立刻回调，不必等整条取完')
    assert.deepEqual([canvas.width, canvas.height], [160, 90], '帧图按长边上限等比缩小，整帧不裁切')
    assert.equal(frames[0]!.dataUrl, 'data:image/jpeg;base64,frame-160x90@0.72')
    assert.equal(released, 1, '整条取完就释放解码器')
  } finally {
    ;(document as any).createElement = originalCreateElement
    dom.close()
  }
})

test('cancelling a filmstrip stops waiting right away instead of holding the decode timeout', async () => {
  const dom = createMarkdownDom()
  const originalCreateElement = document.createElement.bind(document)
  const video: any = { crossOrigin: '', muted: false, preload: '', readyState: 1, currentTime: 0, duration: 8, videoWidth: 640, videoHeight: 360, onloadedmetadata: null, onseeked: null, onerror: null, removeAttribute: () => {}, load: () => {} }
  ;(document as any).createElement = (tag: string) => tag === 'video' ? video : originalCreateElement(tag)
  try {
    const controller = new AbortController()
    const pending = captureVideoFrames('https://media.example/story.mp4', [0, 1_000], { signal: controller.signal })
    controller.abort()
    await assert.rejects(pending, (error: Error) => error.name === 'AbortError', '片段删掉或换排帧计划后取帧要立刻收工')
    assert.equal(video.onloadedmetadata, null, '取消后不留回调，避免迟到的元数据把已放弃的取帧拉回来')
    assert.equal(video.onerror, null)
  } finally {
    ;(document as any).createElement = originalCreateElement
    dom.close()
  }
})

test('timeline filmstrips fill their tiles as the frames arrive and keep the still until then', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = createRequire(import.meta.url)('react-dom/client')
  const originalCreateElement = document.createElement.bind(document)
  const seeks: number[] = []
  const video: any = {
    crossOrigin: '', muted: false, preload: '', readyState: 2, duration: 12, videoWidth: 1280, videoHeight: 720,
    onloadedmetadata: null, onseeked: null, onerror: null,
    set src(_value: string) { queueMicrotask(() => this.onloadedmetadata?.()) },
    removeAttribute: () => {}, load: () => {},
  }
  Object.defineProperty(video, 'currentTime', { get: () => seeks.at(-1) ?? 0, set(value: number) { seeks.push(value); queueMicrotask(() => video.onseeked?.()) } })
  const canvas: any = { width: 0, height: 0, getContext: () => ({ drawImage: () => {} }), toDataURL: () => `data:image/jpeg;base64,frame-${seeks.length}` }
  ;(document as any).createElement = (tag: string) => tag === 'video' ? video : tag === 'canvas' ? canvas : originalCreateElement(tag)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { (document as any).createElement = originalCreateElement; await React.act(async () => root.unmount()); dom.close() })
  const stripLoader = createSourceLoader({ '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/story.mp4' }) }) } })
  const { MediaProjectFilmstrip } = stripLoader.load(stripLoader.source('features/design-canvas/MediaProjectFilmstrip.tsx')) as {
    MediaProjectFilmstrip(props: Record<string, unknown>): React.ReactNode
  }
  const clip = { id: 'clip-1', kind: 'video', source: 'assets/videos/story.mp4', title: '第一镜头', startMs: 1_000, durationMs: 4_000, sourceStartMs: 500 }
  await React.act(async () => root.render(React.createElement(MediaProjectFilmstrip, { sessionId: 's', designPath: '.monkeyai/design/s', clip })))
  const host = container.querySelector<HTMLElement>('.media-project-filmstrip')!
  assert.equal(host.dataset.frames, '4', '4 秒片段在时间轴上排 4 格')
  assert.ok(host.querySelector('.media-project-thumbnail'), '取帧回来之前先显示单张缩略图')
  // 时间轴上滚到可见才开始取帧：4 格各自取自片段素材区间内的每秒一帧。
  await dom.reveal(element => element.classList.contains('media-project-filmstrip'))
  await React.act(async () => { for (let index = 0; index < 80; index++) await Promise.resolve() })
  assert.deepEqual(seeks, [0.5, 1.5, 2.5, 3.5], '按每秒一帧定位，起点是片段自己的素材入点')
  assert.equal(host.querySelector('.media-project-thumbnail'), null, '帧回来后退掉兜底缩略图')
  const tiles = [...host.querySelectorAll('i')]
  assert.equal(tiles.length, 4)
  assert.deepEqual(tiles.map(tile => tile.style.backgroundImage), [1, 2, 3, 4].map(index => `url("data:image/jpeg;base64,frame-${index}")`), '每格各用取自自己时间点的帧')
})
