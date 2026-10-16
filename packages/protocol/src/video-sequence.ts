import type { VideoCanvasNode, VideoSequenceCanvas } from './design-canvas.ts'

export const VIDEO_SEQUENCE_MAX_EDGE = 800

export function videoSequenceCanvas(node: Pick<VideoCanvasNode, 'width' | 'height' | 'sequenceCanvas'>): VideoSequenceCanvas {
  if (node.sequenceCanvas) return { ...node.sequenceCanvas }
  const scale = Math.min(1, VIDEO_SEQUENCE_MAX_EDGE / node.width, VIDEO_SEQUENCE_MAX_EDGE / node.height)
  return { width: Math.max(1, Math.round(node.width * scale)), height: Math.max(1, Math.round(node.height * scale)), fit: 'contain', positionX: .5, positionY: .5 }
}

/** 先在原图上裁剪再缩放，避免极宽/极高图片按 cover 放大时产生巨型中间位图。 */
export function videoSequenceCrop(width: number, height: number, canvas: VideoSequenceCanvas) {
  const ratio = canvas.width / canvas.height
  const cropWidth = Math.max(1, Math.min(width, Math.round(height * ratio)))
  const cropHeight = Math.max(1, Math.min(height, Math.round(width / ratio)))
  return { left: Math.round((width - cropWidth) * canvas.positionX), top: Math.round((height - cropHeight) * canvas.positionY), width: cropWidth, height: cropHeight }
}
