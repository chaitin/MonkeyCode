/**
 * [INPUT]: 媒体工程片段上的音量点，时间相对片段起点。
 * [OUTPUT]: 计算某一时刻的响度，并在裁剪、分割、变速和导出时保持音量线连续。
 * [POS]: 视频工程音频条的音量线；界面拖点、预览和导出共用这里的结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { MediaProjectVolumeKeyframe } from '@monkeyai/protocol'

export interface MediaProjectVolumeClip {
  volume?: number
  volumeKeyframes?: MediaProjectVolumeKeyframe[]
  durationMs: number
}

export interface MediaProjectVolumeAutomation {
  setValueAtTime(value: number, time: number): void
  linearRampToValueAtTime(value: number, time: number): void
  cancelScheduledValues?(time: number): void
}

const clampVolume = (volume: number) => Math.max(0, Math.min(2, volume))

/** 没有音量点时整段用片段音量；有点时，第一点之前和最后一点之后保持该点的响度。 */
export function mediaProjectVolumeAt(clip: MediaProjectVolumeClip, elapsedMs: number): number {
  const points = [...(clip.volumeKeyframes ?? [])].sort((left, right) => left.timeMs - right.timeMs)
  const base = clip.volume ?? 1
  if (!points.length) return base
  const time = Math.max(0, Math.min(clip.durationMs, elapsedMs))
  if (time <= points[0]!.timeMs) return points[0]!.volume
  const last = points[points.length - 1]!
  if (time >= last.timeMs) return last.volume
  for (let index = 1; index < points.length; index++) {
    const right = points[index]!
    if (time > right.timeMs) continue
    if (time === right.timeMs) return right.volume
    const left = points[index - 1]!
    const span = right.timeMs - left.timeMs
    if (span <= 0) return right.volume
    return left.volume + (right.volume - left.volume) * (time - left.timeMs) / span
  }
  return last.volume
}

/** 音量线的折点。第一个点之前保持该点响度，所以起点要单独记一笔，否则渐变会从片段开头就开始。 */
export function mediaProjectVolumeCorners(clip: MediaProjectVolumeClip): Array<{ timeMs: number; volume: number }> {
  const points = [...(clip.volumeKeyframes ?? [])].filter(point => point.timeMs >= 0 && point.timeMs <= clip.durationMs).sort((left, right) => left.timeMs - right.timeMs)
  if (!points.length) return [{ timeMs: 0, volume: clip.volume ?? 1 }]
  const corners = [{ timeMs: 0, volume: mediaProjectVolumeAt(clip, 0) }]
  for (const point of points) {
    const previous = corners[corners.length - 1]!
    if (point.timeMs === previous.timeMs) corners[corners.length - 1] = { timeMs: point.timeMs, volume: point.volume }
    else corners.push({ timeMs: point.timeMs, volume: point.volume })
  }
  return corners
}

/** 画在片段里的线。纵坐标 0 在顶部，对应 100%；超过 100% 的值贴在顶上，和音量滑杆的可见范围一致。 */
export function mediaProjectVolumeLine(clip: MediaProjectVolumeClip): Array<{ x: number; y: number }> {
  const corners = mediaProjectVolumeCorners(clip)
  const last = corners[corners.length - 1]!
  const drawn = last.timeMs < clip.durationMs ? [...corners, { timeMs: clip.durationMs, volume: last.volume }] : corners
  return drawn.map(point => ({
    x: clip.durationMs ? point.timeMs / clip.durationMs * 100 : 0,
    y: 100 - Math.min(1, Math.max(0, point.volume)) * 100,
  }))
}

export function mediaProjectClipAudible(clip: MediaProjectVolumeClip): boolean {
  if (clip.volumeKeyframes?.length) return clip.volumeKeyframes.some(point => point.volume > 0)
  return (clip.volume ?? 1) > 0
}

/** 把音量线写进音频参数。相同响度用定点按住，不同响度才在两点之间过渡。 */
export function scheduleMediaProjectVolume(param: MediaProjectVolumeAutomation, clip: MediaProjectVolumeClip, startSeconds: number) {
  const corners = mediaProjectVolumeCorners(clip)
  param.cancelScheduledValues?.(0)
  let lastTime = Number.NEGATIVE_INFINITY
  const place = (volume: number, time: number, ramp: boolean) => {
    if (!(time > lastTime)) return
    const value = clampVolume(volume)
    if (ramp) param.linearRampToValueAtTime(value, time)
    else param.setValueAtTime(value, time)
    lastTime = time
  }
  place(corners[0]!.volume, startSeconds + corners[0]!.timeMs / 1000, false)
  for (let index = 1; index < corners.length; index++) {
    const previous = corners[index - 1]!
    const current = corners[index]!
    place(current.volume, startSeconds + current.timeMs / 1000, current.volume !== previous.volume)
  }
}

export function scaleMediaProjectVolumeKeyframes(points: MediaProjectVolumeKeyframe[] | undefined, oldDurationMs: number, newDurationMs: number): MediaProjectVolumeKeyframe[] | undefined {
  if (!points?.length) return undefined
  if (!(oldDurationMs > 0) || newDurationMs === oldDurationMs) return points
  const ratio = newDurationMs / oldDurationMs
  return normalizeMediaProjectVolumeKeyframes(points.map(point => ({ ...point, timeMs: point.timeMs * ratio })), newDurationMs)
}

/** 保证时间落在片段内且互不重叠，保存时才不会被拒。 */
export function normalizeMediaProjectVolumeKeyframes(points: MediaProjectVolumeKeyframe[], durationMs: number): MediaProjectVolumeKeyframe[] {
  const sorted = [...points].sort((left, right) => left.timeMs - right.timeMs || left.id.localeCompare(right.id))
  const next: MediaProjectVolumeKeyframe[] = []
  let last = -1
  for (const point of sorted) {
    let timeMs = Math.max(0, Math.min(durationMs, Math.round(point.timeMs)))
    if (timeMs <= last) timeMs = last + 1
    if (timeMs > durationMs) continue
    last = timeMs
    next.push({ ...point, timeMs, volume: clampVolume(point.volume) })
  }
  return next
}

/** 裁到新窗口。窗口边上补一个点，避免一切就把渐变切成突变；整段响度相同则收回成一个音量。 */
export function sliceMediaProjectVolume(source: MediaProjectVolumeClip, fromMs: number, toMs: number, createId: () => string): { volume?: number; volumeKeyframes?: MediaProjectVolumeKeyframe[] } {
  const durationMs = Math.max(0, toMs - fromMs)
  const startVolume = mediaProjectVolumeAt(source, fromMs)
  const endVolume = mediaProjectVolumeAt(source, toMs)
  const interior = (source.volumeKeyframes ?? [])
    .filter(point => point.timeMs > fromMs && point.timeMs < toMs)
    .map(point => ({ ...point, timeMs: point.timeMs - fromMs }))
  const points = normalizeMediaProjectVolumeKeyframes([
    { id: createId(), timeMs: 0, volume: startVolume },
    ...interior,
    { id: createId(), timeMs: durationMs, volume: endVolume },
  ], durationMs)
  const flat = points.every(point => Math.abs(point.volume - startVolume) < 1e-6)
  return flat ? { volume: startVolume } : { volumeKeyframes: points }
}

export function applyMediaProjectVolumeSlice<T extends MediaProjectVolumeClip>(clip: T, source: MediaProjectVolumeClip, fromMs: number, toMs: number, createId: () => string = () => crypto.randomUUID()): T {
  if (!source.volumeKeyframes?.length) return clip
  const sliced = sliceMediaProjectVolume(source, fromMs, toMs, createId)
  const next = { ...clip, ...sliced }
  if (!sliced.volumeKeyframes) delete next.volumeKeyframes
  return next
}
