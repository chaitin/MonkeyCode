import type { MediaProjectMediaClip } from '@monkeyai/protocol'
import { mediaProjectSpeedData } from './media-project-speed'

export interface LocalMediaProgress { stage: 'downloading' | 'reversing' | 'retiming'; progress: number }
export interface PreparedMediaSource { url: string; trimmed: boolean; reversed: boolean; retimedSpeed?: number }
const processed = new Map<string, Promise<PreparedMediaSource>>()
export const needsPreparedSpeed = (clip: MediaProjectMediaClip) => (clip.speed ?? 1) > 4 && !clip.speedRamp?.keyframes.length && !clip.speedRamp?.freezeFrames.length

export async function resolveMediaProjectPlaybackSource(clip: MediaProjectMediaClip, sourceUrl: string, progress?: (value: LocalMediaProgress) => void): Promise<PreparedMediaSource> {
  if (clip.kind === 'image' || !clip.reversed && !needsPreparedSpeed(clip)) return { url: sourceUrl, trimmed: false, reversed: false }
  const key = JSON.stringify([sourceUrl, clip.sourceStartMs ?? 0, mediaProjectSpeedData(clip).originalDuration, clip.reversed ?? false, needsPreparedSpeed(clip) ? clip.speed : null, clip.speedRamp?.pitchCorrection ?? true])
  let pending = processed.get(key)
  if (!pending) {
    pending = (async () => {
      const response = await fetch(sourceUrl)
      if (!response.ok) throw new Error(`读取素材失败：HTTP ${response.status}`)
      let blob = await response.blob(), trimmed = false
      const { reverse, fastForward } = await import('./media-project-ffmpeg')
      if (clip.reversed) { blob = await reverse(blob, clip, false, progress); trimmed = true }
      const retimedSpeed = needsPreparedSpeed(clip) ? clip.speed : undefined
      if (retimedSpeed) { blob = await fastForward(blob, clip, trimmed, progress); trimmed = true }
      return { url: URL.createObjectURL(blob), trimmed, reversed: Boolean(clip.reversed), retimedSpeed }
    })()
    processed.set(key, pending)
    pending.catch(() => processed.delete(key))
  }
  return pending
}
export function mediaProjectPreparedSourceTime(clip: MediaProjectMediaClip, sourceTime: number, prepared: { trimmed: boolean; reversed: boolean; retimedSpeed?: number }) {
  if (!prepared.trimmed) return sourceTime
  const relative = sourceTime - (clip.sourceStartMs ?? 0) / 1000
  return Math.max(0, prepared.reversed ? mediaProjectSpeedData(clip).originalDuration - relative : relative) / (prepared.retimedSpeed ?? 1)
}
