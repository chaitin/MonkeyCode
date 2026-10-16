import type { CanvasNode, MediaProjectCanvasNode, MediaProjectMediaClip, MediaProjectTrack, MediaProjectTrackKind } from '@monkeyai/protocol'

/** 与后端 canvas_append_media_project 一致的单工程轨道上限。 */
export const MEDIA_PROJECT_MAX_TRACKS = 16
/** 图片容器作为静帧进入视频轨时的默认时长，可在时间轴上改动。 */
export const MEDIA_PROJECT_IMAGE_CLIP_MS = 3_000
/** 素材库卡片拖入时间轴时使用的自定义数据类型。 */
export const MEDIA_PROJECT_SOURCE_DRAG_TYPE = 'application/x-monkeyai-media-project-source'

export interface MediaProjectSource {
  id: string
  kind: MediaProjectMediaClip['kind']
  source: string
  title: string
  durationMs: number
  sourceStartMs?: number
  sourceEndMs?: number
}

export const mediaProjectSourceLabel = (kind: MediaProjectMediaClip['kind']) => kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '图片'

export function mediaProjectDuration(tracks: MediaProjectTrack[]): number {
  return tracks.flatMap(track => track.clips).reduce((end, clip) => Math.max(end, clip.startMs + clip.durationMs), 0)
}

/** 画布上有内容的视频、音频和图片容器都能当工程片段用：拖到工程容器上直接落片段，或在「添加媒体」弹窗里挑选；片段复用容器已经写入工作区的源文件，不复制字节。 */
export function projectSourceFromNode(node: CanvasNode): MediaProjectSource | undefined {
  // 空白容器一律不算素材：空白图片容器的源文件是全透明占位图，空白视频容器没有源文件，素材库和「添加媒体」弹窗都不该列，拖进工程也只是一帧看不见的画面。
  if ((node.type === 'video' || node.type === 'image') && node.empty) return undefined
  if (node.type === 'video') {
    if (!node.source) return undefined
    const start = Math.max(0, node.trimStartMs ?? 0)
    const end = node.trimEndMs ?? node.durationMs ?? 0
    if (!(end > start)) return undefined
    return { id: node.id, kind: 'video', source: node.source, title: node.title?.trim() || '视频', durationMs: Math.round(end - start), sourceStartMs: start, sourceEndMs: end }
  }
  if (node.type === 'audio') {
    if (!node.source) return undefined
    const start = Math.max(0, node.trimStartMs ?? 0)
    const end = node.trimEndMs ?? node.durationMs
    if (!(end > start)) return undefined
    return { id: node.id, kind: 'audio', source: node.source, title: node.title?.trim() || '音频', durationMs: Math.round(end - start), sourceStartMs: start, sourceEndMs: end }
  }
  if (node.type === 'image') {
    if (!node.source) return undefined
    return { id: node.id, kind: 'image', source: node.source, title: node.title?.trim() || '图片', durationMs: MEDIA_PROJECT_IMAGE_CLIP_MS }
  }
  return undefined
}

export const projectSourceTrackKind = (source: MediaProjectSource): MediaProjectTrackKind => source.kind === 'audio' ? 'audio' : 'video'

/** 音频工程只收音频；视频工程收视频、图片静帧和音频。 */
export const projectSourceAccepted = (projectKind: 'video' | 'audio', source: MediaProjectSource): boolean => projectKind === 'video' || source.kind === 'audio'

/** 指针被画布捕获，不能依赖 event.target；排除拖动中的容器后按世界坐标命中当前层级。 */
export function canvasMediaProjectDropTarget(nodes: CanvasNode[], memberIds: string[], point: { x: number; y: number }, blocked: (node: CanvasNode) => boolean, groupId?: string): MediaProjectCanvasNode | undefined {
  const ids = new Set(memberIds)
  const members = nodes.filter(node => ids.has(node.id))
  if (!members.length || members.length !== ids.size || members.some(node => node.groupId !== groupId || blocked(node))) return
  const sources = members.map(projectSourceFromNode)
  if (sources.some(source => !source)) return
  const target = nodes.filter(node => !ids.has(node.id) && node.groupId === groupId && !node.hidden && !(node.type === 'html' && node.draft) && point.x >= node.x && point.x <= node.x + node.width && point.y >= node.y && point.y <= node.y + node.height).sort((a, b) => b.zIndex - a.zIndex || nodes.indexOf(b) - nodes.indexOf(a))[0]
  if (target?.type !== 'media-project' || blocked(target)) return
  let neededTracks = 0
  const visualSourceCount = sources.filter(source => Boolean(source && source.kind !== 'audio')).length
  const emptyVisualTracks = target.tracks.filter(track => track.kind === 'video' && !track.locked && track.clips.length === 0).length
  for (const source of sources) {
    if (!source || !projectSourceAccepted(target.projectKind, source)) return
    if (projectSourceTrackKind(source) === 'audio' && !target.tracks.some(track => track.kind === 'audio' && !track.locked)) neededTracks = Math.max(neededTracks, 1)
  }
  neededTracks += Math.max(0, visualSourceCount - emptyVisualTracks)
  return target.tracks.length + neededTracks <= MEDIA_PROJECT_MAX_TRACKS ? target : undefined
}

/** 追加到可用的同类轨道末尾；视频素材可按需独立新建轨道，超出轨道上限时原样返回。 */
export function appendProjectSource(tracks: MediaProjectTrack[], source: MediaProjectSource, createId: () => string = () => crypto.randomUUID(), options?: { separateVideoTrack?: boolean; targetTrackId?: string; startMs?: number }): MediaProjectTrack[] {
  const kind = projectSourceTrackKind(source)
  const next = tracks.map(track => ({ ...track, clips: [...track.clips] }))
  const separateVideoTrack = kind === 'video' && options?.separateVideoTrack
  let track = options?.targetTrackId
    ? next.find(candidate => candidate.id === options.targetTrackId && candidate.kind === kind && !candidate.locked)
    : separateVideoTrack
      ? next.find(candidate => candidate.kind === kind && !candidate.locked && candidate.clips.length === 0)
      : next.find(candidate => candidate.kind === kind && !candidate.locked)
  if (options?.targetTrackId && !track) return tracks
  if (!track) {
    if (next.length >= MEDIA_PROJECT_MAX_TRACKS) return tracks
    track = { id: createId(), kind, name: `${kind === 'video' ? '视频' : '音频'}轨道 ${next.filter(candidate => candidate.kind === kind).length + 1}`, clips: [] }
    next.push(track)
  }
  const startMs = options?.startMs === undefined
    ? track.clips.reduce((end, clip) => Math.max(end, clip.startMs + clip.durationMs), 0)
    : Math.max(0, Math.round(options.startMs))
  const clip: MediaProjectMediaClip = {
    id: createId(), kind: source.kind, source: source.source, title: source.title, startMs, durationMs: source.durationMs,
    ...(source.sourceStartMs === undefined ? {} : { sourceStartMs: source.sourceStartMs, sourceEndMs: source.sourceEndMs ?? source.sourceStartMs + source.durationMs }),
    ...(source.kind === 'audio' ? { volume: 1 } : {}),
  }
  track.clips.push(clip)
  return next
}
