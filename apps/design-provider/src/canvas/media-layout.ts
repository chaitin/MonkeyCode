/**
 * [INPUT]: 依赖画布节点类型与数值、文字规则。
 * [OUTPUT]: 提供媒体容器比例、标题和预览图层的纯计算。
 * [POS]: 图片、视频及预览共用的布局规则；不读写文件或加载原生模块。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import { join } from 'node:path'

import type { CanvasDocument, CanvasNode, CanvasPreviewLayer, HtmlCanvasNode, ImageCanvasNode, VideoCanvasNode } from '@monkeyai/protocol'

export const groupMembership = (groupId?: string): { groupId?: string } => groupId === undefined ? {} : { groupId }

export function preferredContainerSize(document: CanvasDocument, type: Exclude<CanvasNode['type'], 'group'>, width: number, height: number, fallbackLongEdge?: number) {
  const longEdge = document.containerLongEdges?.[type] ?? fallbackLongEdge
  const scale = longEdge === undefined ? 1 : longEdge / Math.max(width, height)
  return { width: width * scale, height: height * scale }
}

export const rotatedSize = (width: number, height: number, rotation = 0) => {
  const radians = rotation * Math.PI / 180
  return { width: Math.abs(width * Math.cos(radians)) + Math.abs(height * Math.sin(radians)), height: Math.abs(width * Math.sin(radians)) + Math.abs(height * Math.cos(radians)) }
}

export const visualBounds = (node: CanvasNode) => {
  const rotated = rotatedSize(node.width, node.height, node.type === 'image' ? node.rotation : 0)
  const centerX = node.x + node.width / 2, centerY = node.y + node.height / 2
  return { left: centerX - rotated.width / 2, top: centerY - rotated.height / 2, right: centerX + rotated.width / 2, bottom: centerY + rotated.height / 2 }
}

export const previewLayer = (node: ImageCanvasNode | HtmlCanvasNode, x: number, y: number, width = node.width, height = node.height, rotation = node.type === 'image' ? node.rotation : undefined): CanvasPreviewLayer => ({
  nodeId: node.id,
  type: node.type,
  path: '',
  x,
  y,
  width,
  height,
  zIndex: node.zIndex,
  ...(rotation ? { rotation } : {}),
  ...(node.type === 'image' && node.flipX ? { flipX: true } : {}),
  ...(node.type === 'image' && node.flipY ? { flipY: true } : {}),
  ...(node.type === 'image' && node.opacity !== undefined ? { opacity: node.opacity } : {}),
  ...(node.type === 'image' && node.crop ? { crop: node.crop } : {}),
  ...(node.type === 'image' && node.mask ? { mask: node.mask } : {}),
  ...(node.type === 'html' && node.contentWidth ? { contentWidth: node.contentWidth } : {}),
  ...(node.type === 'html' && node.contentHeight ? { contentHeight: node.contentHeight } : {}),
})

export function reducedAspectRatio(width: number, height: number) {
  let a = Math.round(width), b = Math.round(height)
  while (b) { const next = a % b; a = b; b = next }
  const divisor = Math.max(1, a)
  return `${Math.round(width) / divisor}:${Math.round(height) / divisor}`
}

export function concreteAspectParts(value: string | undefined) {
  if (!value || value === 'adaptive') return undefined
  const [width, height] = value.split(':').map(Number)
  if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height)) return undefined
  return { width, height }
}

export const canAutoTitleVideo = (node?: VideoCanvasNode) => node?.titleSource !== 'user' && (node?.titleSource === 'prompt' || !node?.title?.trim() || ['视频', '视频容器'].includes(node.title.trim()))

export function boundedVideoTitle(title: string): string {
  const phrase = title.trim().replace(/\s+/gu, ' ')
  const segments = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(phrase)]
  return segments.length > 32 ? `${segments.slice(0, 31).map(part => part.segment).join('')}…` : phrase
}

export function videoPromptTitle(prompt: string): string {
  return boundedVideoTitle(prompt.split(/[\r\n，,。.!！?？;；]+/u).map(part => part.trim()).find(Boolean) ?? '')
}

export function fittedVideoFrame(frame: { x: number; y: number; width: number; height: number }, mediaWidth: number, mediaHeight: number, exact = false) {
  const aspect = mediaWidth / mediaHeight
  const current = frame.width / frame.height
  if (!Number.isFinite(aspect) || aspect <= 0 || !Number.isFinite(current) || Math.abs(current - aspect) / aspect < (exact ? 1e-10 : 0.015)) return frame
  const area = frame.width * frame.height
  const width = exact ? Math.sqrt(area * aspect) : Math.max(1, Math.round(Math.sqrt(area * aspect)))
  const height = exact ? width / aspect : Math.max(1, Math.round(area / width))
  const x = frame.x + (frame.width - width) / 2, y = frame.y + (frame.height - height) / 2
  return { x: exact ? x : Math.round(x), y: exact ? y : Math.round(y), width, height }
}
