/**
 * [INPUT]: 依赖媒体实现、源码加载器和显式宿主替身。
 * [OUTPUT]: 验证音量曲线、增益与调度。
 * [POS]: 媒体功能回归；纯计算用例不读取真实宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MediaProjectMediaClip, MediaProjectTrack } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

const loader = createSourceLoader({ '@/services/host': { windowTarget: () => null, host: {} }, '@hugeicons/react': { HugeiconsIcon: () => null }, '@hugeicons/core-free-icons': {}, '@/services/acp': { connect: async () => ({ request: async () => ({ url: 'https://media.example/clip.mp4' }) }) }, '@/services/design': { designCall: async () => ({ source: 'assets/images/imported.png' }) } })
const volume = loader.load(loader.source('features/design-canvas/media-project-volume.ts')) as {
  mediaProjectVolumeAt(clip: { volume?: number; volumeKeyframes?: Array<{ id: string; timeMs: number; volume: number }>; durationMs: number }, elapsedMs: number): number
  mediaProjectClipAudible(clip: { volume?: number; volumeKeyframes?: Array<{ volume: number }> }): boolean
  scheduleMediaProjectVolume(param: { events: Array<[string, number, number]>; setValueAtTime(value: number, time: number): void; linearRampToValueAtTime(value: number, time: number): void }, clip: { volume?: number; volumeKeyframes?: Array<{ id: string; timeMs: number; volume: number }>; durationMs: number }, startSeconds: number): void
  sliceMediaProjectVolume(source: { volume?: number; volumeKeyframes?: Array<{ id: string; timeMs: number; volume: number }>; durationMs: number }, fromMs: number, toMs: number, createId: () => string): { volume?: number; volumeKeyframes?: Array<{ timeMs: number; volume: number }> }
  scaleMediaProjectVolumeKeyframes(points: Array<{ id: string; timeMs: number; volume: number }> | undefined, oldDurationMs: number, newDurationMs: number): Array<{ timeMs: number; volume: number }> | undefined
}
const { trimMediaProjectClip } = loader.load(loader.source('features/design-canvas/media-project-trim.ts')) as {
  trimMediaProjectClip(tracks: MediaProjectTrack[], options: { trackId: string; clipId: string; edge: 'start' | 'end'; boundaryMs: number }): MediaProjectTrack[]
}
const { splitMediaProjectClip } = loader.load(loader.source('features/design-canvas/MediaProjectTools.tsx')) as {
  splitMediaProjectClip(tracks: MediaProjectTrack[], trackId: string, clipId: string, atMs: number, createId?: () => string): MediaProjectTrack[]
}

const points = [
  { id: 'pin', timeMs: 8_000, volume: 1 },
  { id: 'down', timeMs: 12_000, volume: .2 },
  { id: 'hold', timeMs: 20_000, volume: .2 },
  { id: 'up', timeMs: 23_000, volume: 1 },
]
const clip = { volume: 1, durationMs: 30_000, volumeKeyframes: points }

test('volume line holds outside points and ramps between them', () => {
  assert.equal(volume.mediaProjectVolumeAt(clip, 1_000), 1)
  assert.equal(volume.mediaProjectVolumeAt(clip, 8_000), 1)
  assert.equal(volume.mediaProjectVolumeAt(clip, 10_000), .6)
  assert.equal(volume.mediaProjectVolumeAt(clip, 12_000), .2)
  assert.equal(volume.mediaProjectVolumeAt(clip, 16_000), .2)
  assert.equal(volume.mediaProjectVolumeAt({ durationMs: 1_000, volume: .4 }, 500), .4)
  assert.equal(volume.mediaProjectVolumeAt({ durationMs: 1_000, volume: 1, volumeKeyframes: [{ id: 'only', timeMs: 400, volume: .3 }] }, 0), .3)
  assert.equal(volume.mediaProjectVolumeAt({ durationMs: 1_000, volume: 1, volumeKeyframes: [{ id: 'only', timeMs: 400, volume: .3 }] }, 900), .3)
})

test('scheduling keeps the level flat until the first pinned point', () => {
  const events: Array<[string, number, number]> = []
  const param = {
    events,
    setValueAtTime(value: number, time: number) { events.push(['set', value, time]) },
    linearRampToValueAtTime(value: number, time: number) { events.push(['ramp', value, time]) },
  }
  volume.scheduleMediaProjectVolume(param, clip, 2)
  assert.deepEqual(events.slice(0, 4), [['set', 1, 2], ['set', 1, 10], ['ramp', .2, 14], ['set', .2, 22]])
  assert.equal(volume.mediaProjectClipAudible({ volume: 0, volumeKeyframes: [{ volume: .2 }] }), true)
  assert.equal(volume.mediaProjectClipAudible({ volume: 0, volumeKeyframes: [{ volume: 0 }] }), false)
})

test('trim and split keep the ramp continuous instead of jumping', () => {
  let n = 0
  const ids = () => 'v' + ++n
  const sliced = volume.sliceMediaProjectVolume(clip, 9_000, 13_000, ids)
  assert.equal(sliced.volumeKeyframes?.[0]?.volume, .8)
  assert.equal(sliced.volumeKeyframes?.at(-1)?.volume, .2)
  assert.equal(sliced.volumeKeyframes?.[0]?.timeMs, 0)
  const audio: MediaProjectMediaClip = { id: 'music', kind: 'audio', source: 'assets/audio/music.wav', startMs: 0, durationMs: 30_000, volume: 1, volumeKeyframes: points }
  const tracks: MediaProjectTrack[] = [{ id: 'audio', kind: 'audio', name: '音频', clips: [audio] }]
  const trimmed = trimMediaProjectClip(tracks, { trackId: 'audio', clipId: 'music', edge: 'start', boundaryMs: 9_000 })
  const trimmedClip = trimmed[0]!.clips[0] as MediaProjectMediaClip
  assert.equal(trimmedClip.durationMs, 21_000)
  assert.equal(trimmedClip.volumeKeyframes?.[0]?.timeMs, 0)
  assert.equal(trimmedClip.volumeKeyframes?.[0]?.volume, .8)
  const split = splitMediaProjectClip(tracks, 'audio', 'music', 10_000, ids)
  const [left, right] = split[0]!.clips as MediaProjectMediaClip[]
  assert.equal(left.volumeKeyframes?.at(-1)?.volume, .6)
  assert.equal(right.volumeKeyframes?.[0]?.volume, .6)
  assert.equal(right.volumeKeyframes?.[0]?.timeMs, 0)
})

test('speed change scales volume points with the new clip length', () => {
  const scaled = volume.scaleMediaProjectVolumeKeyframes(points, 30_000, 15_000)
  assert.deepEqual(scaled?.map(point => point.timeMs), [4_000, 6_000, 10_000, 11_500])
})
