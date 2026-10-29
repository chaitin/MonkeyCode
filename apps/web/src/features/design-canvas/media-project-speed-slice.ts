import type { MediaProjectMediaClip, MediaProjectSpeedKeyframe } from '@monkeyai/protocol'
import { mediaProjectSpeedEngine } from './media-project-speed'
import { applyMediaProjectVolumeSlice } from './media-project-volume'

/** 分割/裁剪变速片段时同时裁剪素材窗口、曲线和定格，而不是把时间轴毫秒直接加到素材入点。 */
export function sliceMediaProjectSpeedClip(clip: MediaProjectMediaClip, fromMs: number, toMs: number, id = clip.id): MediaProjectMediaClip {
  const engine = mediaProjectSpeedEngine(clip), from = fromMs / 1000, to = toMs / 1000
  const a = engine.getSourceTimeAtPlaybackTime(from), b = engine.getSourceTimeAtPlaybackTime(to)
  const minimumWindow = Math.min(.001, engine.data.originalDuration)
  const low = Math.min(Math.min(a, b), engine.data.originalDuration - minimumWindow)
  const high = Math.max(low + minimumWindow, Math.max(a, b))
  const progressStart = engine.reverse ? engine.data.originalDuration - a : a
  const progressEnd = engine.reverse ? engine.data.originalDuration - b : b
  const sourceStartMs = (clip.sourceStartMs ?? 0) + low * 1000
  const windowDuration = high - low
  const points: MediaProjectSpeedKeyframe[] = engine.data.keyframes.length ? [
    { id: crypto.randomUUID(), time: 0, speed: engine.getSpeedAtSourceTime(progressStart), easing: 'linear' },
    ...engine.data.keyframes.filter(frame => frame.time > progressStart && frame.time < progressEnd).map(frame => ({ ...frame, time: frame.time - progressStart })),
    { id: crypto.randomUUID(), time: windowDuration, speed: engine.getSpeedAtSourceTime(progressEnd), easing: 'linear' },
  ] : []
  const freezeFrames = engine.data.freezeFrames.filter(frame => frame.startTime < to && frame.startTime + frame.duration > from).map(frame => ({ ...frame, sourceTime: Math.max(0, Math.min(windowDuration, frame.sourceTime - low)), startTime: Math.max(0, frame.startTime - from), duration: Math.min(to, frame.startTime + frame.duration) - Math.max(from, frame.startTime) }))
  const sliced = { ...clip, id, startMs: clip.startMs + fromMs, durationMs: toMs - fromMs, sourceStartMs, sourceEndMs: sourceStartMs + windowDuration * 1000, ...(clip.speedRamp ? { speedRamp: { ...engine.data, originalDuration: windowDuration, keyframes: points, freezeFrames } } : {}) }
  return applyMediaProjectVolumeSlice(sliced, clip, fromMs, toMs)
}
