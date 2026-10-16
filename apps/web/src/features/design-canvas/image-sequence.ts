import { VIDEO_SEQUENCE_MAX_EDGE, type CanvasNode, type ImageCanvasNode, type VideoCanvasNode, type VideoTimelineClip, type VideoSequenceCanvas } from '@monkeyai/protocol'

export const IMAGE_SEQUENCE_FRAME_MS = 100
export const IMAGE_SEQUENCE_MAX_FRAMES = 120

export interface ImageSequenceInput {
  imageNodeId?: string
  name?: string
  dataUrl?: string
  expandGif?: boolean
}

export function imageSequenceTargetReason(node: VideoCanvasNode, blocked: boolean): string | undefined {
  if (blocked) return '目标容器已锁定或正在处理，请稍后添加图片'
  if (node.source) return '已有视频不能直接添加图片，请使用视频工程混剪'
  if ((node.clips?.length ?? 0) >= IMAGE_SEQUENCE_MAX_FRAMES) return '图片序列最多支持 120 帧'
}

export function imageSequenceDropTarget(nodes: CanvasNode[], memberIds: string[], point: { x: number; y: number }, groupId?: string): VideoCanvasNode | undefined {
  const ids = new Set(memberIds)
  if (!memberIds.length || memberIds.some(id => !nodes.some(node => node.id === id && node.type === 'image' && !node.empty && node.source && node.groupId === groupId))) return
  const target = nodes.map((node, index) => ({ node, index }))
    .filter(({ node }) => !ids.has(node.id) && !node.hidden && !(node.type === 'html' && node.draft) && node.groupId === groupId && point.x >= node.x && point.x <= node.x + node.width && point.y >= node.y && point.y <= node.y + node.height)
    .sort((a, b) => b.node.zIndex - a.node.zIndex || b.index - a.index)[0]?.node
  return target?.type === 'video' ? target : undefined
}

export function sortSequenceImages(images: ImageCanvasNode[]): ImageCanvasNode[] {
  return [...images].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id))
}

export function sequenceClips(clips: VideoTimelineClip[]): VideoTimelineClip[] {
  let cursor = 0
  return clips.map(clip => {
    const next = { ...clip, startMs: cursor }
    cursor += clip.durationMs
    return next
  })
}

/** GIF 的延时单位是 10ms，编辑、播放与编码使用同一份量化后的时长。 */
export function sequenceFrameDuration(milliseconds: number): number {
  return Math.max(20, Math.min(60_000, Math.round(milliseconds / 10) * 10))
}

export function sequenceCanvasRatio(canvas: VideoSequenceCanvas, ratio: number): VideoSequenceCanvas {
  const edge = Math.max(canvas.width, canvas.height)
  return { ...canvas, width: Math.max(1, Math.round(ratio >= 1 ? edge : edge * ratio)), height: Math.max(1, Math.round(ratio >= 1 ? edge / ratio : edge)), positionX: .5, positionY: .5 }
}

export function sequenceCanvasSize(canvas: VideoSequenceCanvas, dimension: 'width' | 'height', value: number, ratio?: number): VideoSequenceCanvas {
  const size = Math.max(1, Math.min(VIDEO_SEQUENCE_MAX_EDGE, Math.round(value)))
  let width = dimension === 'width' ? size : canvas.width
  let height = dimension === 'height' ? size : canvas.height
  if (ratio) { if (dimension === 'width') height = Math.max(1, Math.round(width / ratio)); else width = Math.max(1, Math.round(height * ratio)) }
  const scale = Math.min(1, VIDEO_SEQUENCE_MAX_EDGE / width, VIDEO_SEQUENCE_MAX_EDGE / height)
  return { ...canvas, width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

export function sequencePanCrop(canvas: VideoSequenceCanvas, source: { width: number; height: number }, viewport: { width: number; height: number }, dx: number, dy: number): VideoSequenceCanvas {
  const scale = Math.max(viewport.width / source.width, viewport.height / source.height)
  const freeX = Math.max(0, source.width * scale - viewport.width), freeY = Math.max(0, source.height * scale - viewport.height)
  const unit = (value: number) => Math.max(0, Math.min(1, Math.round(value * 10000) / 10000))
  return { ...canvas, positionX: freeX > .01 ? unit(canvas.positionX - dx / freeX) : canvas.positionX, positionY: freeY > .01 ? unit(canvas.positionY - dy / freeY) : canvas.positionY }
}

export function sequencePlaybackPosition(elapsedMs: number, durationMs: number, loopCount: number): { positionMs: number; ended: boolean } {
  if (durationMs <= 0) return { positionMs: 0, ended: true }
  // Sharp 已把 GIF 的重复次数规范为总播放次数；1 播放一次，0 无限循环。
  const ended = loopCount > 0 && elapsedMs >= durationMs * loopCount
  return { positionMs: ended ? durationMs : elapsedMs % durationMs, ended }
}
