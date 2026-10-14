import type { CanvasNode, MediaProjectCanvasNode, MediaProjectMediaClip, MediaProjectTrack, MediaProjectTrackKind } from '@monkeyai/protocol'

/** 与后端 canvas_append_media_project 一致的单工程轨道上限。 */
export const MEDIA_PROJECT_MAX_TRACKS = 16
/** 图片容器作为静帧进入视频轨时的默认时长，可在时间轴上改动。 */
export const MEDIA_PROJECT_IMAGE_CLIP_MS = 3_000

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

/** 画布上的视频、音频和图片容器都能直接进工程：片段复用容器已经写入工作区的源文件，不复制字节。 */
export function projectSourceFromNode(node: CanvasNode): MediaProjectSource | undefined {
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
  const needed = new Set<MediaProjectTrackKind>()
  for (const source of sources) {
    if (!source || !projectSourceAccepted(target.projectKind, source)) return
    const kind = projectSourceTrackKind(source)
    if (!target.tracks.some(track => track.kind === kind && !track.locked)) needed.add(kind)
  }
  return target.tracks.length + needed.size <= MEDIA_PROJECT_MAX_TRACKS ? target : undefined
}

/** 追加到第一条可用的同类轨道末尾，没有可用轨道时新建一条；超出轨道上限时原样返回。 */
export function appendProjectSource(tracks: MediaProjectTrack[], source: MediaProjectSource, createId: () => string = () => crypto.randomUUID()): MediaProjectTrack[] {
  const kind = projectSourceTrackKind(source)
  const next = tracks.map(track => ({ ...track, clips: [...track.clips] }))
  let track = next.find(candidate => candidate.kind === kind && !candidate.locked)
  if (!track) {
    if (next.length >= MEDIA_PROJECT_MAX_TRACKS) return tracks
    track = { id: createId(), kind, name: `${kind === 'video' ? '视频' : '音频'}轨道 ${next.filter(candidate => candidate.kind === kind).length + 1}`, clips: [] }
    next.push(track)
  }
  const startMs = track.clips.reduce((end, clip) => Math.max(end, clip.startMs + clip.durationMs), 0)
  const clip: MediaProjectMediaClip = {
    id: createId(), kind: source.kind, source: source.source, title: source.title, startMs, durationMs: source.durationMs,
    ...(source.sourceStartMs === undefined ? {} : { sourceStartMs: source.sourceStartMs, sourceEndMs: source.sourceEndMs ?? source.sourceStartMs + source.durationMs }),
    ...(source.kind === 'audio' ? { volume: 1 } : {}),
  }
  track.clips.push(clip)
  return next
}
