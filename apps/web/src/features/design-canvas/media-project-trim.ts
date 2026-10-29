import type { MediaProjectClip, MediaProjectMediaClip, MediaProjectTrack } from '@monkeyai/protocol'
import { mediaProjectSpeedData } from './media-project-speed'
import { sliceMediaProjectSpeedClip } from './media-project-speed-slice'
import { applyMediaProjectVolumeSlice } from './media-project-volume'

/** 片段最短 100ms：比一帧还短既点不中也导不出内容，和剪辑弹窗的下限保持一致。 */
export const MEDIA_PROJECT_MIN_CLIP_MS = 100

export type MediaProjectTrimEdge = 'start' | 'end'

/** 音视频片段记着素材内的入点，图片和文字没有素材内时间。 */
const sourceIn = (clip: MediaProjectClip) => clip.kind === 'video' || clip.kind === 'audio' ? Math.max(0, clip.sourceStartMs ?? 0) : 0

/**
 * 拖动边界的可落点范围（毫秒）：音视频受素材首尾限制，图片和文字的时长自由。
 * 素材真实时长还没读出来时右边界不给延长，宁可拖不动，也不拖出黑场或静音。
 */
export function mediaProjectTrimRange(clip: MediaProjectClip, edge: MediaProjectTrimEdge, sourceDurationMs?: number): { min: number; max: number } {
  const endMs = clip.startMs + clip.durationMs
  const minimum = Math.min(MEDIA_PROJECT_MIN_CLIP_MS, clip.durationMs)
  const speed = clip.kind === 'text' ? 1 : clip.speed ?? 1
  const reversed = clip.kind !== 'text' && clip.reversed
  const curved = clip.kind !== 'text' && Boolean(clip.speedRamp?.keyframes.length || clip.speedRamp?.freezeFrames.length)
  const timed = clip.kind === 'video' || clip.kind === 'audio'
  const sourceEnd = clip.kind === 'text' ? 0 : clip.sourceEndMs ?? sourceIn(clip) + clip.durationMs * speed
  if (edge === 'start') {
    const headroom = curved ? 0 : reversed && timed ? sourceDurationMs === undefined ? 0 : Math.max(0, sourceDurationMs - sourceEnd) / speed : sourceIn(clip) / speed
    const min = Math.max(0, clip.startMs - headroom)
    return { min, max: Math.max(min, endMs - minimum) }
  }
  const tail = curved ? clip.durationMs : timed ? reversed ? sourceEnd / speed : sourceDurationMs === undefined ? clip.durationMs : (sourceDurationMs - sourceIn(clip)) / speed : undefined
  return { min: clip.startMs + minimum, max: tail === undefined ? Number.POSITIVE_INFINITY : clip.startMs + Math.max(minimum, tail) }
}

/** 拖动片段边界：起点边界连同素材入点一起挪，终点边界只改时长；两端都不会越过素材首尾。 */
export function trimMediaProjectClip(tracks: MediaProjectTrack[], options: { trackId: string; clipId: string; edge: MediaProjectTrimEdge; boundaryMs: number; sourceDurationMs?: number }): MediaProjectTrack[] {
  const track = tracks.find(item => item.id === options.trackId)
  const clip = track?.clips.find(item => item.id === options.clipId)
  if (!track || !clip || track.locked) return tracks
  const range = mediaProjectTrimRange(clip, options.edge, options.sourceDurationMs)
  const boundaryMs = Math.max(range.min, Math.min(range.max, Math.round(options.boundaryMs)))
  const endMs = clip.startMs + clip.durationMs
  const startMs = options.edge === 'start' ? boundaryMs : clip.startMs
  const durationMs = (options.edge === 'start' ? endMs : boundaryMs) - startMs
  if (startMs === clip.startMs && durationMs === clip.durationMs) return tracks
  // 头尾任一端的裁剪都要同步素材入点，出点跟着时长走；图片和文字只改时间轴上的位置与长度。
  const offset = startMs - clip.startMs
  let trimmed: MediaProjectClip
  if (clip.kind !== 'text' && (clip.speed !== undefined || clip.reversed || clip.speedRamp)) {
    if (clip.speedRamp?.keyframes.length || clip.speedRamp?.freezeFrames.length) trimmed = sliceMediaProjectSpeedClip(clip, offset, offset + durationMs)
    else {
      const speed = clip.speed ?? 1, data = mediaProjectSpeedData(clip)
      const sourceOut = (clip.sourceEndMs ?? (clip.sourceStartMs ?? 0) + data.originalDuration * 1000) - offset * speed
      const sourceStartMs = Math.max(0, clip.reversed ? sourceOut - durationMs * speed : (clip.sourceStartMs ?? 0) + offset * speed)
      const sourceEndMs = clip.reversed ? sourceOut : sourceStartMs + durationMs * speed
      trimmed = { ...clip, startMs, durationMs, sourceStartMs, sourceEndMs, ...(clip.speedRamp ? { speedRamp: { ...data, originalDuration: durationMs * speed / 1000 } } : {}) }
    }
  } else trimmed = clip.kind === 'video' || clip.kind === 'audio'
    ? { ...clip, startMs, durationMs, sourceStartMs: sourceIn(clip) + offset, sourceEndMs: sourceIn(clip) + offset + durationMs }
    : { ...clip, startMs, durationMs }
  if (clip.kind === 'video' || clip.kind === 'audio') trimmed = applyMediaProjectVolumeSlice(trimmed as MediaProjectMediaClip, clip, offset, offset + durationMs)
  return tracks.map(item => item.id === track.id ? { ...item, clips: item.clips.map(candidate => candidate.id === clip.id ? trimmed : candidate) } : item)
}
