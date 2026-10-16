import { COMPOSER_HEIGHT, editorViewportInsets, htmlViewportInsets, imageViewportInsets, videoViewportInsets } from './composer-geometry.ts'

export type BlankContainerKind = 'image' | 'video' | 'video-project' | 'audio-project' | 'text' | 'html' | 'slide'

interface Point { x: number; y: number }
interface ViewportSize { width: number; height: number }
interface NodeLabelAnchor extends Point { id: string; zIndex: number; width?: number }

function estimatedTextWidth(value: string): number {
  return [...value].reduce((width, character) => width + (/[^\u0000-\u00ff]/.test(character) ? 12 : character === ' ' ? 4 : 7), 0)
}

export function estimatedNodeLabelWidth(title: string, typeLabel: string | undefined, maxWidth: number): number {
  const typeWidth = typeLabel ? 14 + 4 + 12 + estimatedTextWidth(typeLabel) + 5 : 0
  return Math.min(Math.max(maxWidth, 0), Math.ceil(typeWidth + estimatedTextWidth(title)))
}

function nodeLabelsOverlapHorizontally(a: NodeLabelAnchor, b: NodeLabelAnchor, gap: number): boolean {
  const aRight = a.x + (a.width ?? 0)
  const bRight = b.x + (b.width ?? 0)
  return a.x <= bRight + gap && b.x <= aRight + gap
}

export function nodeLabelStackLevels(nodes: NodeLabelAnchor[], rowPitch = 0): Map<string, number> {
  const levels = new Map<string, number>()
  const pitch = Math.max(rowPitch, 1)
  const remaining = new Set(nodes)

  while (remaining.size > 0) {
    const seed = remaining.values().next().value!
    const group: NodeLabelAnchor[] = []
    const pending = [seed]
    remaining.delete(seed)
    while (pending.length > 0) {
      const node = pending.pop()!
      group.push(node)
      for (const candidate of remaining) {
        if (nodeLabelsOverlapHorizontally(node, candidate, rowPitch) && Math.abs(node.y - candidate.y) < pitch) {
          remaining.delete(candidate)
          pending.push(candidate)
        }
      }
    }

    const top = Math.min(...group.map(node => node.y))
    const rows: NodeLabelAnchor[][] = []
    const ordered = group.sort((a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id))
    for (const node of ordered) {
      const available = rows.findIndex(row => row.every(item => !nodeLabelsOverlapHorizontally(node, item, rowPitch)))
      const row = available < 0 ? rows.length : available
      if (available < 0) rows.push([node])
      else rows[row]!.push(node)
      const level = (node.y - (top - row * pitch)) / pitch
      levels.set(node.id, Number.isFinite(level) ? level : 0)
    }
  }

  return levels
}

const DEFAULT_SIZE: Record<BlankContainerKind, ViewportSize> = {
  image: { width: 400, height: 400 },
  video: { width: 400, height: 400 },
  'video-project': { width: 1440, height: 900 },
  'audio-project': { width: 560, height: 180 },
  text: { width: 400, height: 400 },
  html: { width: 1440, height: 900 },
  slide: { width: 1920, height: 1080 },
}

export function blankContainerPlacement(input: {
  kind: BlankContainerKind
  origin: Point
  viewport: ViewportSize
  offset: Point
  scale: number
  longEdge?: number
}): Point & ViewportSize {
  const scale = Math.max(input.scale, 0.01)
  // 新建白板与图片共用屏幕尺寸和边界规则，不随低缩放变成小卡片。
  const kind = input.kind === 'text' ? 'image' : input.kind
  const base = DEFAULT_SIZE[kind]
  const media = kind === 'image' || kind === 'video' || kind === 'audio-project'
  const targetWidth = Math.max(1, input.viewport.width * (media ? 0.55 : 0.72))
  const targetHeight = Math.max(1, input.viewport.height * (media ? 0.45 : 0.72))
  const hasComposer = kind === 'image' || kind === 'video'
  const mediaInsets = videoViewportInsets(input.viewport)
  const insets = kind === 'html' || kind === 'video-project' ? htmlViewportInsets(input.viewport) : kind === 'video' ? mediaInsets : kind === 'image' ? imageViewportInsets(input.viewport.height) : editorViewportInsets(input.viewport.height, hasComposer ? COMPOSER_HEIGHT : 0)
  const availableWidth = Math.max(1, input.viewport.width - insets.left! - insets.right!)
  const availableHeight = Math.max(1, input.viewport.height - insets.top! - insets.bottom!)
  const mediaScreen = hasComposer
    ? Math.max(1, Math.min(input.viewport.width - mediaInsets.left! - mediaInsets.right!, input.viewport.height - mediaInsets.top! - mediaInsets.bottom!))
    : 0
  const shrink = Math.min(1, Math.min(targetWidth, availableWidth) / (base.width * scale), Math.min(targetHeight, availableHeight) / (base.height * scale))
  // 按屏幕尺寸创建，但图片和视频的实际边长都限制在 4096px，避免低缩放产生超大容器。
  const preferredScale = input.longEdge === undefined ? undefined : input.longEdge / Math.max(base.width, base.height)
  // 已有手动尺寸偏好时按世界坐标继承，不再随视口或缩放缩小。
  const width = preferredScale !== undefined ? base.width * preferredScale : hasComposer ? Math.max(1, Math.floor(Math.min(mediaScreen / scale, 4096))) : Math.max(1, Math.floor(base.width * shrink))
  const height = preferredScale !== undefined ? base.height * preferredScale : hasComposer ? width : Math.max(1, Math.floor(base.height * shrink))
  // 输入框比容器宽时，约束整个组合的中心，而不只是容器的左右边缘。
  const groupWidth = hasComposer ? Math.max(width * scale, Math.min(620, Math.max(520, width * scale), availableWidth)) : width * scale
  const horizontalSpace = insets.left! + (groupWidth - width * scale) / 2
  const left = (horizontalSpace - input.offset.x) / scale
  const top = (insets.top! - input.offset.y) / scale
  const right = (input.viewport.width - input.offset.x - horizontalSpace) / scale
  const bottom = (input.viewport.height - input.offset.y - insets.bottom!) / scale
  const x = Math.min(Math.max(input.origin.x, left), Math.max(left, right - width))
  const y = Math.min(Math.max(input.origin.y, top), Math.max(top, bottom - height))
  return { x, y, width, height }
}
