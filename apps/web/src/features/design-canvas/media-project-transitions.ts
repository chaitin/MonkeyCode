/**
 * [INPUT]: 依赖媒体工程速度映射、轨道片段和持久化的转场类型。
 * [OUTPUT]: 提供七种转场的目录、接缝判定、时长限制与两侧片段的逐帧采样。
 * [POS]: 播放器和导出器共用几何与透明度；编辑器按窗口语言读取目录文案。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { mediaProjectSpeedEngine } from './media-project-speed'
import type { MediaProjectClip, MediaProjectMediaClip, MediaProjectTrack, MediaProjectTransition, MediaProjectTransitionKind } from '@monkeyai/protocol'

export interface MediaProjectTransitionEntry {
  kind: MediaProjectTransitionKind
  label: string
  description: string
  swatch: [string, string]
}

export const MEDIA_PROJECT_TRANSITIONS: Array<Pick<MediaProjectTransitionEntry, 'kind' | 'swatch'>> = [
  { kind: 'cross-dissolve', swatch: ['#3a4a63', '#8fa4c4'] },
  { kind: 'fade-black', swatch: ['#0a0a0c', '#4a4d55'] },
  { kind: 'fade-white', swatch: ['#f2f4f8', '#aab4c4'] },
  { kind: 'wipe', swatch: ['#2f3a4d', '#9fb0c9'] },
  { kind: 'slide', swatch: ['#33405a', '#a9bad6'] },
  { kind: 'push', swatch: ['#2b3648', '#93a8c8'] },
  { kind: 'zoom', swatch: ['#354157', '#b3c4de'] },
]

export function mediaProjectTransitionEntries(t: (key: string) => string): MediaProjectTransitionEntry[] {
  return MEDIA_PROJECT_TRANSITIONS.map(item => ({ ...item,
    label: t('mediaTimeline.transitions.names.' + item.kind),
    description: t('mediaTimeline.transitions.descriptions.' + item.kind),
  }))
}

export const MEDIA_PROJECT_TRANSITION_DEFAULT_MS = 1_000
export const MEDIA_PROJECT_TRANSITION_MIN_MS = 200
export const MEDIA_PROJECT_TRANSITION_MAX_MS = 3_000
export const MEDIA_PROJECT_TRANSITION_DRAG_TYPE = 'application/x-monkeyai-media-transition'
/** 与当前 30fps 导出对齐：拖动取整和素材小数时长造成的一帧内误差不应阻断转场。 */
export const MEDIA_PROJECT_TRANSITION_ADJACENCY_MS = 1000 / 30

export function isMediaProjectTransitionKind(value: string): value is MediaProjectTransitionKind {
  return MEDIA_PROJECT_TRANSITIONS.some(item => item.kind === value)
}

/** 整个片段左半区选择前接缝，右半区选择后接缝，不要求精确拖到几像素宽的边界。 */
export function mediaProjectTransitionDropTarget(track: MediaProjectTrack, timeMs: number): MediaProjectMediaClip | undefined {
  if (track.kind !== 'video' || track.locked || track.hidden) return undefined
  const clips = track.clips.filter((clip): clip is MediaProjectMediaClip => clip.kind === 'video' || clip.kind === 'image')
  const hit = clips.find(clip => timeMs >= clip.startMs && timeMs < clip.startMs + clip.durationMs)
  if (!hit) return undefined
  if (timeMs < hit.startMs + hit.durationMs / 2) return previousAdjacentClip(clips, hit) ? hit : undefined
  return clips.find(clip => previousAdjacentClip(clips, clip)?.id === hit.id)
}

export function applyMediaProjectTransitionAtBoundary(tracks: MediaProjectTrack[], trackId: string, clipId: string, kind: MediaProjectTransitionKind): MediaProjectTrack[] {
  const track = tracks.find(item => item.id === trackId)
  const clip = track?.clips.find(item => item.id === clipId)
  if (!track || track.locked || !clip || clip.kind === 'text' || !mediaProjectTransitionBoundary(track, clip)) return tracks
  const previous = previousAdjacentClip(track.clips.filter((item): item is MediaProjectMediaClip => item.kind === 'video' || item.kind === 'image'), clip)!
  const transition = { kind, durationMs: mediaProjectTransitionDuration(MEDIA_PROJECT_TRANSITION_DEFAULT_MS, previous, clip) }
  return tracks.map(item => item.id !== trackId ? item : { ...item, clips: item.clips.map(candidate => candidate.id !== clipId || candidate.kind === 'text' ? candidate : { ...candidate, transition }) })
}

export function mediaProjectTransitionBoundary(track: MediaProjectTrack, clip: MediaProjectMediaClip): boolean {
  return track.kind === 'video' && !track.hidden && (clip.kind === 'video' || clip.kind === 'image') && Boolean(previousAdjacentClip(track.clips.filter((item): item is MediaProjectMediaClip => item.kind === 'video' || item.kind === 'image'), clip))
}

export function mediaProjectTransitionDuration(durationMs: number, outgoing: MediaProjectMediaClip, incoming: MediaProjectMediaClip): number {
  return Math.min(durationMs, outgoing.durationMs * 2, incoming.durationMs * 2)
}

export function updateMediaProjectTransition(tracks: MediaProjectTrack[], trackId: string, clipId: string, update: Partial<MediaProjectTransition> | undefined): MediaProjectTrack[] {
  const track = tracks.find(item => item.id === trackId)
  const clip = track?.clips.find(item => item.id === clipId)
  if (!track || track.locked || !clip || clip.kind === 'text' || !clip.transition) return tracks
  const previous = previousAdjacentClip(track.clips.filter((item): item is MediaProjectMediaClip => item.kind === 'video' || item.kind === 'image'), clip)
  const transition = update ? { ...clip.transition, ...update } : undefined
  if (transition && previous) transition.durationMs = mediaProjectTransitionDuration(transition.durationMs, previous, clip)
  if (transition?.kind === clip.transition.kind && transition?.durationMs === clip.transition.durationMs) return tracks
  return tracks.map(item => item.id !== trackId ? item : { ...item, clips: item.clips.map(candidate => candidate.id === clipId ? { ...candidate, transition } : candidate) })
}

export function setMediaProjectTransition(transition: MediaProjectTransition | undefined, kind: MediaProjectTransitionKind | undefined): MediaProjectTransition | undefined {
  if (!kind) return undefined
  return { kind, durationMs: transition?.durationMs ?? MEDIA_PROJECT_TRANSITION_DEFAULT_MS }
}

/**
 * 转场挂在片段起始边界，与同一轨道里紧邻它前一个片段之间过渡。
 * 容忍一帧内的边界误差，明显空隙仍不产生过渡，避免跨越空白强行混叠。
 */
export function previousAdjacentClip(clips: MediaProjectMediaClip[], clip: MediaProjectMediaClip): MediaProjectMediaClip | undefined {
  let previous: MediaProjectMediaClip | undefined
  for (const candidate of clips) {
    if (candidate.id !== clip.id && candidate.startMs < clip.startMs && (!previous || candidate.startMs > previous.startMs)) previous = candidate
  }
  return previous && Math.abs(previous.startMs + previous.durationMs - clip.startMs) <= MEDIA_PROJECT_TRANSITION_ADJACENCY_MS ? previous : undefined
}

export interface MediaProjectTransitionPreviewPair {
  outgoing: MediaProjectMediaClip
  incoming: MediaProjectMediaClip
}

export function mediaProjectTransitionPreviewPair(tracks: MediaProjectTrack[], selected?: MediaProjectClip): MediaProjectTransitionPreviewPair | undefined {
  const visualTracks = tracks.filter(track => track.kind === 'video' && !track.hidden)
  const pairAt = (track: MediaProjectTrack, clip: MediaProjectMediaClip) => {
    const clips = track.clips.filter((item): item is MediaProjectMediaClip => item.kind === 'video' || item.kind === 'image')
    const outgoing = previousAdjacentClip(clips, clip)
    return outgoing ? { outgoing, incoming: clip } : undefined
  }
  if (selected?.kind === 'video' || selected?.kind === 'image') {
    const track = visualTracks.find(track => track.clips.some(clip => clip.id === selected.id))
    if (!track) return undefined
    const incomingPair = pairAt(track, selected)
    if (incomingPair) return incomingPair
    // 选中首片段时预览紧邻后片段，不借用其他轨道或跨越空隙。
    for (const clip of track.clips) {
      if (clip.kind !== 'video' && clip.kind !== 'image') continue
      const pair = pairAt(track, clip)
      if (pair?.outgoing.id === selected.id) return pair
    }
    return undefined
  }
  for (const track of visualTracks) {
    for (const clip of [...track.clips].sort((a, b) => a.startMs - b.startMs)) {
      if (clip.kind !== 'video' && clip.kind !== 'image') continue
      const pair = pairAt(track, clip)
      if (pair) return pair
    }
  }
  return undefined
}

export function mediaProjectTransitionPreviewTime(clip: MediaProjectMediaClip, edge: 'start' | 'end'): number {
  return mediaProjectClipSourceTime(clip, clip.startMs + (edge === 'end' ? clip.durationMs : 0))
}

/**
 * 转场居中跨越接缝，前后各占一半；最长覆盖较短片段时长的两倍。
 */
export function mediaProjectTransitionPhase(clip: MediaProjectMediaClip, previous: MediaProjectMediaClip | undefined, currentMs: number): { kind: MediaProjectTransitionKind; progress: number } | undefined {
  if (!clip.transition || !previous) return undefined
  const duration = mediaProjectTransitionDuration(clip.transition.durationMs, previous, clip)
  if (duration <= 0) return undefined
  const elapsed = currentMs - (previous.startMs + previous.durationMs - duration / 2)
  if (elapsed < 0 || elapsed >= duration) return undefined
  return { kind: clip.transition.kind, progress: elapsed / duration }
}

/** 淡入黑/白需要「先淡出再淡入」，用峰值曲线合成一层纯色遮罩。 */
export function mediaProjectTransitionFade(kind: MediaProjectTransitionKind, progress: number): { color: string; opacity: number } | undefined {
  if (kind !== 'fade-black' && kind !== 'fade-white') return undefined
  const fadeEnd = 1 / 2.1, holdEnd = 1.1 / 2.1
  const peak = progress < fadeEnd ? progress / fadeEnd : progress <= holdEnd ? 1 : (1 - progress) / (1 - holdEnd)
  return { color: kind === 'fade-black' ? '#000000' : '#ffffff', opacity: Math.min(1, Math.max(0, peak)) }
}

/** 新片段的进入方式，渲染层把返回值直接映射成 CSS，保证预览与导出用同一套曲线。 */
export function mediaProjectTransitionEnter(kind: MediaProjectTransitionKind, progress: number): { opacity: number; translateX: number; scale: number; wipe: number } {
  const linear = Math.min(1, Math.max(0, progress))
  const eased = kind === 'cross-dissolve' ? linear * linear * (3 - 2 * linear) : linear
  switch (kind) {
    case 'cross-dissolve': return { opacity: eased, translateX: 0, scale: 1, wipe: 100 }
    case 'slide': return { opacity: 1, translateX: (1 - eased) * 100, scale: 1, wipe: 100 }
    case 'push': return { opacity: 1, translateX: (1 - eased) * 100, scale: 1, wipe: 100 }
    case 'zoom': return { opacity: eased, translateX: 0, scale: .5 + .5 * eased, wipe: 100 }
    case 'wipe': return { opacity: 1, translateX: 0, scale: 1, wipe: eased * 100 }
    case 'fade-black':
    case 'fade-white': return { opacity: eased < 1.1 / 2.1 ? 0 : 1, translateX: 0, scale: 1, wipe: 100 }
    default: return { opacity: 1, translateX: 0, scale: 1, wipe: 100 }
  }
}

export function mediaProjectTransitionExit(kind: MediaProjectTransitionKind, progress: number): number {
  const phase = Math.max(0, Math.min(1, progress))
  if (kind === 'fade-black' || kind === 'fade-white') return phase < 1 / 2.1 ? 0 : 1
  if (kind === 'cross-dissolve') return phase * phase * (3 - 2 * phase)
  return kind === 'zoom' ? phase : 0
}

export function mediaProjectTransitionExitTransform(kind: MediaProjectTransitionKind, progress: number): { translateX: number; scale: number } | undefined {
  if (kind === 'push') return { translateX: -100 * progress, scale: 1 }
  if (kind === 'zoom') return { translateX: 0, scale: 1 + progress }
  return undefined
}

/** 按左闭右开窗口取帧，出点前保留一微秒让解码器定位尾帧，不按固定帧率提前截断画面。 */
export function mediaProjectClipSourceTime(clip: MediaProjectMediaClip, currentMs: number): number {
  const start = clip.sourceStartMs ?? 0
  if (clip.speed === undefined && !clip.reversed && !clip.speedRamp) {
    const end = Math.max(start, Math.min(start + clip.durationMs, clip.sourceEndMs ?? Infinity))
    const lastFrame = Math.max(start, end - Math.min(.001, (end - start) / 2))
    return Math.max(start, Math.min(lastFrame, start + currentMs - clip.startMs))
  }
  const engine = mediaProjectSpeedEngine(clip)
  const sourceDuration = engine.data.originalDuration * 1000
  const elapsed = Math.max(0, Math.min(clip.durationMs, currentMs - clip.startMs)) / 1000
  return start + Math.max(0, Math.min(sourceDuration - Math.min(.001, sourceDuration / 2), engine.getSourceTimeAtPlaybackTime(elapsed) * 1000))
}

export interface MediaProjectTransitionRender {
  /** 接缝前后两侧片段都可见，时间窗外回到普通片段范围。 */
  visible(clip: MediaProjectMediaClip): boolean
  /** 新片段的进入样式，非转场期间为空对象。 */
  enter(clip: MediaProjectMediaClip): { opacity: number; translateX: number; scale: number; wipe: number } | undefined
  /** 前一个片段在转场中是否需要淡出。 */
  exit(clip: MediaProjectMediaClip): number | undefined
  /** 前一个片段的位移/缩放，推动等转场需要同时移动两侧片段。 */
  exitTransform(clip: MediaProjectMediaClip): { translateX: number; scale: number } | undefined
  /** 整屏纯色遮罩，用于淡入黑/白场。 */
  fade?: { color: string; opacity: number }
}

/**
 * 汇总当前播放头处所有转场，播放器与导出都从这里取样式，
 * 避免两条渲染路径各写一套过渡曲线而出现预览与成片不一致。
 */
export function mediaProjectTransitionRender(clips: MediaProjectMediaClip[], currentMs: number, tracks?: MediaProjectTrack[]): MediaProjectTransitionRender {
  const active = clips.filter(clip => currentMs >= clip.startMs && currentMs < clip.startMs + clip.durationMs)
  const entering = new Map<string, { opacity: number; translateX: number; scale: number; wipe: number }>()
  const exiting = new Map<string, number>()
  const exitTransforms = new Map<string, { translateX: number; scale: number }>()
  let fade: { color: string; opacity: number } | undefined
  for (const clip of clips) {
    const siblings = tracks
      ? tracks.find(track => track.kind === 'video' && !track.hidden && track.clips.some(candidate => candidate.id === clip.id))?.clips.filter((candidate): candidate is MediaProjectMediaClip => candidate.kind === 'video' || candidate.kind === 'image') ?? []
      : clips
    const previous = previousAdjacentClip(siblings, clip)
    const phase = mediaProjectTransitionPhase(clip, previous, currentMs)
    if (!phase || !previous) continue
    entering.set(clip.id, mediaProjectTransitionEnter(phase.kind, phase.progress))
    exiting.set(previous.id, mediaProjectTransitionExit(phase.kind, phase.progress))
    const transform = mediaProjectTransitionExitTransform(phase.kind, phase.progress)
    if (transform) exitTransforms.set(previous.id, transform)
    const overlay = mediaProjectTransitionFade(phase.kind, phase.progress)
    if (overlay) fade = overlay
  }
  return {
    visible: clip => active.some(item => item.id === clip.id) || entering.has(clip.id) || exiting.has(clip.id),
    enter: clip => entering.get(clip.id),
    exit: clip => exiting.get(clip.id),
    exitTransform: clip => exitTransforms.get(clip.id),
    ...(fade ? { fade } : {}),
  }
}
