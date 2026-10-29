import type { MediaProjectMediaClip, MediaProjectSpeedKeyframe, MediaProjectSpeedRamp } from '@monkeyai/protocol'
import { scaleMediaProjectVolumeKeyframes } from './media-project-volume'

// MiniMax Design 3.0.21：clip-studio 的 t5 速度引擎、O0/f0 预设与 Jl 缓动。
export const SPEED_PRESETS = [.25, .5, .75, 1, 1.25, 1.5, 2, 3, 5]
export const CURVE_SPEED_PRESETS = [.25, .5, .75, 1, 1.5, 2, 4, 8]
export const CURVE_MIN_SPEED = .1
export const CURVE_MAX_SPEED = 20
const point = (time: number, speed: number, easing: MediaProjectSpeedKeyframe['easing'] = 'linear') => ({ time, speed, easing })
export const SPEED_CURVE_PRESETS = [
  { id: 'flash', name: '闪速', description: '中段快速加速', keyframes: [point(0, .5, 'easeInQuad'), point(.3, 4, 'easeOutQuad'), point(.7, 4, 'easeInQuad'), point(1, .5)] },
  { id: 'smooth-slow-mo', name: '平滑慢动作', description: '逐渐减速后再加速', keyframes: [point(0, 1, 'easeInOutCubic'), point(.3, .3), point(.7, .3, 'easeInOutCubic'), point(1, 1)] },
  { id: 'jump-cut', name: '跳切', description: '快速与正常速度交替', keyframes: [point(0, 1), point(.2, 3), point(.4, 1), point(.6, 3), point(.8, 1), point(1, 3)] },
  { id: 'montage', name: '蒙太奇', description: '全程逐步加速', keyframes: [point(0, 1, 'easeInQuart'), point(.5, 1.5, 'easeInQuart'), point(1, 3)] },
  { id: 'hero-moment', name: '高光时刻', description: '高潮处戏剧性减速', keyframes: [point(0, 1.5, 'easeInCubic'), point(.35, .2), point(.65, .2, 'easeOutCubic'), point(1, 1.5)] },
  { id: 'bullet-time', name: '子弹时间', description: '中间接近定格', keyframes: [point(0, 2, 'easeInExpo'), point(.4, .1), point(.6, .1, 'easeOutExpo'), point(1, 2)] },
]

export function speedEasing(value: number, easing: MediaProjectSpeedKeyframe['easing']) {
  const t = Math.max(0, Math.min(1, value))
  switch (easing) {
    case 'easeInQuad': return t * t
    case 'easeOutQuad': return t * (2 - t)
    case 'ease-in-out': return t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
    case 'easeInOutCubic': return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
    case 'easeInQuart': return Math.pow(t, 4)
    case 'easeInCubic': return t * t * t
    case 'easeOutCubic': return 1 - Math.pow(1 - t, 3)
    case 'easeInExpo': return t === 0 ? 0 : Math.pow(2, 10 * t - 10)
    case 'easeOutExpo': return t === 1 ? 1 : 1 - Math.pow(2, -10 * t)
    default: return t
  }
}

export function mediaProjectSpeedData(clip: MediaProjectMediaClip): MediaProjectSpeedRamp {
  return clip.speedRamp ?? { originalDuration: Math.max(0, (clip.sourceEndMs ?? ((clip.sourceStartMs ?? 0) + clip.durationMs * (clip.speed ?? 1))) - (clip.sourceStartMs ?? 0)) / 1000, keyframes: [], freezeFrames: [], pitchCorrection: true }
}

export class MediaProjectSpeedEngine {
  readonly data: MediaProjectSpeedRamp
  readonly baseSpeed: number
  readonly reverse: boolean
  constructor(clip: MediaProjectMediaClip) {
    const data = mediaProjectSpeedData(clip)
    this.data = { ...data, keyframes: [...data.keyframes].sort((a, b) => a.time - b.time), freezeFrames: [...data.freezeFrames].sort((a, b) => a.startTime - b.startTime) }
    this.baseSpeed = clip.speed ?? 1
    this.reverse = clip.reversed ?? false
  }
  getSpeedAtSourceTime(time: number): number {
    const frames = this.data.keyframes
    if (!frames.length) return this.baseSpeed
    if (time <= frames[0]!.time) return frames[0]!.speed
    if (time >= frames[frames.length - 1]!.time) return frames[frames.length - 1]!.speed
    for (let i = 0; i < frames.length - 1; i++) {
      const a = frames[i]!, b = frames[i + 1]!
      if (time >= a.time && time <= b.time) return a.speed + (b.speed - a.speed) * speedEasing(b.time > a.time ? (time - a.time) / (b.time - a.time) : 0, a.easing)
    }
    return this.baseSpeed
  }
  getEffectiveDuration(): number {
    if (!this.data.keyframes.length) return this.data.originalDuration / this.baseSpeed
    const step = this.data.originalDuration / 1000
    let duration = 0
    for (let i = 0; i < 1000; i++) duration += step / this.getSpeedAtSourceTime(i * step)
    return duration
  }
  integratePlaybackTime(sourceTime: number): number {
    const steps = Math.max(100, Math.ceil(sourceTime * 100)), step = sourceTime / steps
    let duration = 0
    for (let i = 0; i < steps; i++) duration += step / this.getSpeedAtSourceTime(i * step)
    return duration
  }
  getFreezeFrameAtTime(time: number) { return this.data.freezeFrames.find(frame => time >= frame.startTime && time < frame.startTime + frame.duration) }
  getSourceTimeAtPlaybackTime(time: number): number {
    const freeze = this.getFreezeFrameAtTime(time)
    if (freeze) return freeze.sourceTime
    let playbackTime = time
    for (const frame of this.data.freezeFrames) {
      if (frame.startTime + frame.duration <= time) playbackTime -= frame.duration
      else if (frame.startTime < time) break
    }
    let sourceTime: number
    if (this.data.keyframes.length) {
      if (playbackTime <= 0) sourceTime = 0
      else if (playbackTime >= this.getEffectiveDuration()) sourceTime = this.data.originalDuration
      else {
        let low = 0, high = this.data.originalDuration
        while (high - low > .0001) {
          const middle = (low + high) / 2
          if (this.integratePlaybackTime(middle) < playbackTime) low = middle
          else high = middle
        }
        sourceTime = (low + high) / 2
      }
    } else sourceTime = playbackTime * this.baseSpeed
    // 原版在曲线首尾提前返回，漏掉倒放；适配时统一在钳制前反转，避免首帧闪到素材开头。
    if (this.reverse) sourceTime = this.data.originalDuration - sourceTime
    return Math.max(0, Math.min(this.data.originalDuration, sourceTime))
  }
}

const engines = new WeakMap<MediaProjectMediaClip, MediaProjectSpeedEngine>()
export function mediaProjectSpeedEngine(clip: MediaProjectMediaClip) {
  let engine = engines.get(clip)
  if (!engine) { engine = new MediaProjectSpeedEngine(clip); engines.set(clip, engine) }
  return engine
}

export function mediaProjectPlaybackRate(clip: MediaProjectMediaClip, currentMs: number): number {
  const engine = mediaProjectSpeedEngine(clip), elapsed = Math.max(0, currentMs - clip.startMs) / 1000
  if (engine.getFreezeFrameAtTime(elapsed)) return 0
  const sourceTime = engine.getSourceTimeAtPlaybackTime(elapsed)
  return engine.getSpeedAtSourceTime(engine.reverse ? engine.data.originalDuration - sourceTime : sourceTime)
}

export function updateMediaProjectSpeed(clip: MediaProjectMediaClip, patch: Partial<Pick<MediaProjectMediaClip, 'speed' | 'reversed'>>, rampPatch?: Partial<MediaProjectSpeedRamp>): MediaProjectMediaClip {
  const data = mediaProjectSpeedData(clip)
  const next = { ...clip, ...patch, sourceEndMs: clip.sourceEndMs ?? (clip.sourceStartMs ?? 0) + data.originalDuration * 1000, speedRamp: { ...data, ...rampPatch } }
  const engine = new MediaProjectSpeedEngine(next)
  // 定格时长需进入时间轴；否则新增的定格会被旧片段终点截断。
  const durationMs = Math.max(1, Math.round((engine.getEffectiveDuration() + engine.data.freezeFrames.reduce((sum, frame) => sum + frame.duration, 0)) * 1000))
  const volumeKeyframes = scaleMediaProjectVolumeKeyframes(clip.volumeKeyframes, clip.durationMs, durationMs)
  const result = { ...next, durationMs }
  if (volumeKeyframes) result.volumeKeyframes = volumeKeyframes
  else delete result.volumeKeyframes
  return result
}
