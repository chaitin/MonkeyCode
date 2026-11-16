/**
 * [INPUT]: 依赖媒体实现、源码加载器和显式宿主替身。
 * [OUTPUT]: 验证字幕与裁剪、速度及反向播放的时间映射。
 * [POS]: 媒体功能回归；纯计算用例不读取真实宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { MediaProjectMediaClip, VideoSubtitle } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const drawn: VideoSubtitle[] = []
const loader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} }, './video-subtitles': { subtitleVisible: (subtitle: VideoSubtitle, time: number) => time >= subtitle.startMs && (subtitle.endMs === undefined || time < subtitle.endMs), drawVideoSubtitle: (_ctx: unknown, subtitle: VideoSubtitle) => drawn.push(subtitle) } })
const { drawMediaProjectVideoSubtitles } = loader.load(loader.source('features/design-canvas/media-project-subtitles.ts')) as typeof import('../src/features/design-canvas/media-project-subtitles.ts')
const { splitMediaProjectClip } = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {}, '@/services/acp': {}, './AudioNodeContent': {}, '@/services/design': {} }).load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as typeof import('../src/features/design-canvas/MediaProjectTools.tsx')
const subtitle: VideoSubtitle = { id: 's', text: '对白', x: .5, y: .2, fontFamily: 'Arial', fontSize: 48, fontWeight: 700, color: '#ffffff', startMs: 2_000, endMs: 3_000 }
const clip: MediaProjectMediaClip = { id: 'c', kind: 'video', source: 'assets/videos/a.mp4', startMs: 5_000, durationMs: 4_000, sourceStartMs: 1_000, sourceEndMs: 5_000, subtitles: [subtitle] }
const visible = (item: MediaProjectMediaClip, time: number) => { drawn.length = 0; drawMediaProjectVideoSubtitles({} as CanvasRenderingContext2D, item, time, 1080, 1920); return drawn.length > 0 }

test('container subtitles follow trims, moves and left-closed right-open source timing', () => {
  assert.equal(visible(clip, 5_999), false)
  assert.equal(visible(clip, 6_000), true)
  assert.equal(visible(clip, 6_999), true)
  assert.equal(visible(clip, 7_000), false)
  assert.equal(visible({ ...clip, startMs: 10_000 }, 11_000), true)
  assert.equal(visible({ ...clip, subtitles: [{ ...subtitle, endMs: undefined }] }, 8_999), true)
})

test('speed changes and reversing use the same source clock as the video', () => {
  const fast = { ...clip, durationMs: 2_000, speed: 2 }
  assert.equal(visible(fast, 5_499), false)
  assert.equal(visible(fast, 5_500), true)
  assert.equal(visible(fast, 6_000), false)
  assert.equal(visible({ ...clip, reversed: true }, 7_500), true)
})

test('splitting a video keeps source-relative subtitles on both resulting pieces', () => {
  const tracks = splitMediaProjectClip([{ id: 'v', kind: 'video', name: '视频', clips: [clip] }], 'v', 'c', 6_500, () => '00000000-0000-4000-8000-000000000001')
  const [left, right] = tracks[0]!.clips as MediaProjectMediaClip[]
  assert.deepEqual(left!.subtitles, [subtitle])
  assert.deepEqual(right!.subtitles, [subtitle])
  assert.equal(visible(left!, 6_400), true)
  assert.equal(visible(right!, 6_500), true)
  assert.equal(visible(right!, 7_000), false)
})
