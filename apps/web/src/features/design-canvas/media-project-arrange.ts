/**
 * [INPUT]: 只依赖协议里的片段与轨道类型（类型导入，运行时无依赖）。
 * [OUTPUT]: 导出片段排布、同轨/跨轨移动与向前合并空隙的判定和更新函数。
 * [POS]: design-canvas 媒体工程时间轴的排布规则，负责自由落位、重叠交换与关闭前方空隙。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { MediaProjectClip, MediaProjectTrack } from '@monkeyai/protocol'

/**
 * 同一轨道里拖动片段：空白区域自由落点；与其他片段重叠时交换双方位置。
 * 因此时间轴可以保留真实空隙，但拖到已有片段上不会互相覆盖，而是让两个片段换位。
 * 返回时保留 clips 数组顺序，避免时间轴排布影响素材库顺序。
 */
export function arrangeMediaProjectClips(clips: MediaProjectClip[], clipId: string, startMs: number): MediaProjectClip[] {
  const dragged = clips.find(clip => clip.id === clipId)
  if (!dragged) return clips
  const start = Math.max(0, Math.round(startMs))
  const end = start + dragged.durationMs
  const others = clips.filter(clip => clip.id !== clipId)
  const overlapped = others
    .map(clip => ({ clip, overlap: Math.min(end, clip.startMs + clip.durationMs) - Math.max(start, clip.startMs) }))
    .filter(item => item.overlap > 0)
    .sort((left, right) => right.overlap - left.overlap)[0]?.clip
  const settled = overlapped
    ? clips.map(clip => clip.id === dragged.id
      ? { ...clip, startMs: overlapped.startMs }
      : clip.id === overlapped.id
        ? { ...clip, startMs: dragged.startMs }
        : clip)
    : clips.map(clip => clip.id === dragged.id ? { ...clip, startMs: start } : clip)
  return settled
}

/** 取同轨前方所有片段的最右端，防止嵌套重叠片段被误认成空隙；第一个片段可贴到零点。 */
export function mediaProjectClipGapStart(track: MediaProjectTrack, clipId: string): number | undefined {
  if (track.locked) return undefined
  const clip = track.clips.find(item => item.id === clipId)
  if (!clip) return undefined
  const startMs = track.clips.reduce((end, item) => item.id !== clipId && item.startMs <= clip.startMs ? Math.max(end, item.startMs + item.durationMs) : end, 0)
  return startMs < clip.startMs ? startMs : undefined
}

/** 只前移目标片段，不走拖动的重叠交换逻辑，也不取整素材的小数毫秒边界。 */
export function closeMediaProjectClipGap(tracks: MediaProjectTrack[], options: { trackId: string; clipId: string }): MediaProjectTrack[] {
  const track = tracks.find(item => item.id === options.trackId)
  const startMs = track && mediaProjectClipGapStart(track, options.clipId)
  if (startMs === undefined) return tracks
  return tracks.map(item => item.id === options.trackId ? { ...item, clips: item.clips.map(clip => clip.id === options.clipId ? { ...clip, startMs } : clip) } : item)
}

/** 拖动只作用于一条轨道：锁定轨道与其他轨道原样返回。 */
export function moveMediaProjectClip(tracks: MediaProjectTrack[], options: { trackId: string; clipId: string; startMs: number }): MediaProjectTrack[] {
  const track = tracks.find(item => item.id === options.trackId)
  if (!track || track.locked || !track.clips.some(clip => clip.id === options.clipId)) return tracks
  const clips = arrangeMediaProjectClips(track.clips, options.clipId, options.startMs)
  // 排布没变时（落点与原来同一位置、也没有邻居需要让位）保留原轨道引用。
  if (clips.every((clip, index) => clip === track.clips[index])) return tracks
  return tracks.map(item => item.id === track.id ? { ...item, clips } : item)
}

/** 跨轨移动片段：只允许落到相同类型且未锁定的轨道，目标轨道上的片段按同轨规则让位。 */
export function moveMediaProjectClipToTrack(tracks: MediaProjectTrack[], options: { trackId: string; targetTrackId: string; clipId: string; startMs: number }): MediaProjectTrack[] {
  if (options.trackId === options.targetTrackId) return moveMediaProjectClip(tracks, options)
  const sourceTrack = tracks.find(track => track.id === options.trackId)
  const targetTrack = tracks.find(track => track.id === options.targetTrackId)
  const clip = sourceTrack?.clips.find(item => item.id === options.clipId)
  if (!sourceTrack || !targetTrack || !clip || sourceTrack.locked || targetTrack.locked || sourceTrack.kind !== targetTrack.kind) return tracks
  const moved = { ...clip, startMs: Math.max(0, Math.round(options.startMs)) }
  const targetClips = arrangeMediaProjectClips([...targetTrack.clips, moved], moved.id, moved.startMs)
  return tracks.map(track => track.id === sourceTrack.id
    ? { ...track, clips: track.clips.filter(item => item.id !== clip.id) }
    : track.id === targetTrack.id
      ? { ...track, clips: targetClips }
      : track)
}
