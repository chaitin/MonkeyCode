import { randomUUID } from 'node:crypto'
import { videoAudioProjectTracks } from '@monkeyai/protocol'
import type { CanvasDocument, MediaProjectCanvasNode, MediaProjectMediaClip, MediaProjectTrack } from '@monkeyai/protocol'
import { CanvasError } from './store.ts'
import { placementNear, placementText } from './source-placement.ts'

export interface CompositionClip {
  node_id: string
  start_ms?: number
  duration_ms?: number
  source_start_ms?: number
  source_end_ms?: number
  title?: string
}
export interface CompositionInput {
  title: string
  clips: CompositionClip[]
  expected_duration_ms?: number
  placement_node_id?: string
  x?: number
  y?: number
  width?: number
  height?: number
}

/** 只引用真实节点的原始媒体，整个计划验证通过后才创建工程；不修改原素材或已有工程。 */
export function composeMediaProject(document: CanvasDocument, input: CompositionInput): { node: MediaProjectCanvasNode; sourceIds: string[] } {
  const fail = (): never => { throw new CanvasError('invalid_canvas_composition') }
  const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0
  const nonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
  if (!input || Object.keys(input).some(key => !['title', 'clips', 'expected_duration_ms', 'placement_node_id', 'x', 'y', 'width', 'height'].includes(key)) || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 200 || !Array.isArray(input.clips) || !input.clips.length || input.clips.length > 200) fail()
  if ([input.x, input.y].some(value => value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) || [input.width, input.height, input.expected_duration_ms].some(value => value !== undefined && !positive(value))) fail()
  const tracks: MediaProjectTrack[] = []
  const primary = new Map<'video' | 'audio', MediaProjectTrack>()
  const sources = input.clips.map(item => {
    if (!item || typeof item !== 'object' || Object.keys(item).some(key => !['node_id', 'start_ms', 'duration_ms', 'source_start_ms', 'source_end_ms', 'title'].includes(key)) || typeof item.node_id !== 'string') fail()
    if ([item.start_ms, item.source_start_ms].some(value => value !== undefined && !nonnegative(value)) || [item.duration_ms, item.source_end_ms].some(value => value !== undefined && !positive(value)) || item.title !== undefined && (typeof item.title !== 'string' || item.title.length > 200)) fail()
    const source = document.nodes.find(node => node.id === item.node_id)
    if (!source || source.type !== 'image' && source.type !== 'video' && source.type !== 'audio' || !source.source || 'empty' in source && source.empty) return fail()
    if (source.type === 'video' && (source.clips?.length || source.watermark || source.colorGrading)) throw new CanvasError('canvas_composition_requires_rendered_source')
    const kind = source.type === 'audio' ? 'audio' : 'video'
    let track = primary.get(kind)
    if (!track) { track = { id: randomUUID(), kind, name: kind === 'video' ? '画面' : '声音', clips: [] }; tracks.push(track); primary.set(kind, track) }
    const startMs = item.start_ms ?? track.clips.reduce((end, clip) => Math.max(end, clip.startMs + clip.durationMs), 0)
    let clip: MediaProjectMediaClip
    if (source.type === 'image') {
      if (!positive(item.duration_ms) || item.source_start_ms !== undefined || item.source_end_ms !== undefined) return fail()
      if (source.crop || source.mask?.length || source.rotation || source.flipX || source.flipY || source.opacity !== undefined && source.opacity !== 1) throw new CanvasError('canvas_composition_requires_rendered_source')
      clip = { id: randomUUID(), kind: 'image', source: source.source, title: item.title ?? source.title, startMs, durationMs: item.duration_ms }
    } else {
      if (!positive(source.durationMs)) return fail()
      const lower = source.trimStartMs ?? 0, upper = Math.min(source.trimEndMs ?? source.durationMs, source.durationMs)
      const sourceStartMs = item.source_start_ms ?? lower
      const sourceEndMs = item.source_end_ms ?? (item.duration_ms === undefined ? upper : sourceStartMs + item.duration_ms)
      const durationMs = sourceEndMs - sourceStartMs
      if (!positive(durationMs) || sourceStartMs < lower || sourceEndMs > upper || item.duration_ms !== undefined && Math.abs(item.duration_ms - durationMs) > 0.001) return fail()
      clip = { id: randomUUID(), kind: source.type, source: source.source, title: item.title ?? source.title, startMs, durationMs, sourceStartMs, sourceEndMs, volume: 1, ...(source.type === 'video' && source.subtitles?.length ? { subtitles: structuredClone(source.subtitles) } : {}), ...(source.type === 'video' && source.audioTracks?.length ? { audioTracks: structuredClone(source.audioTracks) } : {}) }
    }
    if (track.clips.some(other => startMs < other.startMs + other.durationMs && startMs + clip.durationMs > other.startMs)) throw new CanvasError('canvas_composition_overlapping_clips')
    track.clips.push(clip)
    if (source.type === 'video') tracks.push(...videoAudioProjectTracks(source.audioTracks ?? [], clip.sourceStartMs ?? 0, clip.sourceEndMs ?? source.durationMs!, clip.startMs, randomUUID))
    if (tracks.length > 16) throw new CanvasError('invalid_canvas_composition')
    return source
  })
  const durationMs = tracks.flatMap(track => track.clips).reduce((end, clip) => Math.max(end, clip.startMs + clip.durationMs), 0)
  if (durationMs > 24 * 60 * 60 * 1000 || input.expected_duration_ms !== undefined && Math.abs(durationMs - input.expected_duration_ms) > 1) throw new CanvasError('canvas_composition_duration_mismatch')
  const visual = sources.find(source => source.type !== 'audio')
  if (!visual) return fail()
  const width = input.width ?? visual.width, height = input.height ?? visual.height
  const placement = placementText(document, input.placement_node_id)
  const groupId = placement ? placement.groupId : sources.every(source => source.groupId === sources[0]!.groupId) ? sources[0]!.groupId : undefined
  const position = placementNear(document, placement ?? visual, { width, height }, groupId)
  const node: MediaProjectCanvasNode = {
    id: randomUUID(), type: 'media-project', projectKind: 'video', title: input.title.trim(),
    x: input.x ?? position.x, y: input.y ?? position.y, width, height,
    zIndex: Math.max(-1, ...document.nodes.map(node => node.zIndex)) + 1,
    ...(groupId ? { groupId } : {}), durationMs, tracks,
  }
  return { node, sourceIds: [...new Set(sources.map(source => source.id))] }
}
