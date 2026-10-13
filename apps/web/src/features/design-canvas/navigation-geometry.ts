import type { CanvasNode } from '@monkeyai/protocol'

export interface Point { x: number; y: number }
export interface Rect extends Point { width: number; height: number }
export interface ViewportInsets { top?: number; right?: number; bottom?: number; left?: number }

export function nodeBounds(node: CanvasNode): Rect {
  const angle = (node.type === 'image' ? node.rotation ?? 0 : 0) * Math.PI / 180
  const width = Math.abs(node.width * Math.cos(angle)) + Math.abs(node.height * Math.sin(angle))
  const height = Math.abs(node.width * Math.sin(angle)) + Math.abs(node.height * Math.cos(angle))
  return { x: node.x + (node.width - width) / 2, y: node.y + (node.height - height) / 2, width, height }
}

/** Topmost container under a minimap click. Exact hits win; slop only covers a near miss. */
export function hitMinimapNode(nodes: { id: string; zIndex: number; rect: Rect }[], point: Point, slop = 0): string | undefined {
  const pick = (pad: number) => {
    let hit: { id: string; zIndex: number; index: number } | undefined
    nodes.forEach((node, index) => {
      const { rect } = node
      if (point.x < rect.x - pad || point.y < rect.y - pad || point.x > rect.x + rect.width + pad || point.y > rect.y + rect.height + pad) return
      if (!hit || node.zIndex > hit.zIndex || (node.zIndex === hit.zIndex && index > hit.index)) hit = { id: node.id, zIndex: node.zIndex, index }
    })
    return hit?.id
  }
  return pick(0) ?? (slop > 0 ? pick(slop) : undefined)
}

export function bounds(rects: Rect[]): Rect {
  if (!rects.length) return { x: 0, y: 0, width: 0, height: 0 }
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  for (const rect of rects) {
    x = Math.min(x, rect.x); y = Math.min(y, rect.y)
    right = Math.max(right, rect.x + rect.width); bottom = Math.max(bottom, rect.y + rect.height)
  }
  return { x, y, width: right - x, height: bottom - y }
}

export function fitView(rects: Rect[], size: { width: number; height: number }): { offset: Point; scale: number } {
  if (!rects.length) return { offset: { x: size.width / 2, y: size.height / 2 }, scale: 1 }
  const content = bounds(rects)
  const scale = Math.max(0.01, Math.min(4, Math.max(1, size.width - 96) / Math.max(1, content.width), Math.max(1, size.height - 96) / Math.max(1, content.height)))
  return { offset: { x: size.width / 2 - (content.x + content.width / 2) * scale, y: size.height / 2 - (content.y + content.height / 2) * scale }, scale }
}

function primaryRect(rects: Rect[], preferred?: Rect): Rect {
  if (preferred && preferred.width > 0 && preferred.height > 0) return preferred
  return rects.reduce((best, rect) => rect.x < best.x - 0.5 || (Math.abs(rect.x - best.x) <= 0.5 && rect.y < best.y) ? rect : best)
}

/** Slides are laid out as one horizontal strip. Fitting that strip pins zoom at the 1% floor. */
function isHorizontalStrip(rects: Rect[]): boolean {
  if (rects.length < 2) return false
  const sorted = [...rects].sort((a, b) => a.x - b.x || a.y - b.y)
  const sample = sorted[0]
  if (!sample || sample.width < 1 || sample.height < 1) return false
  return sorted.every((rect, index) => {
    if (Math.abs(rect.width - sample.width) > sample.width * 0.15 || Math.abs(rect.height - sample.height) > sample.height * 0.15) return false
    if (index === 0) return true
    const previous = sorted[index - 1]
    if (!previous) return false
    const gap = rect.x - (previous.x + previous.width)
    return Math.abs(rect.y - previous.y) <= sample.height * 0.35 && gap >= -sample.width * 0.05 && gap <= sample.width
  })
}

export function fitSessionView(rects: Rect[], size: { width: number; height: number }, preferred?: Rect): { offset: Point; scale: number } {
  if (rects.length === 0) return fitView(rects, size)
  const full = fitView(rects, size)
  if (!isHorizontalStrip(rects) && full.scale > 0.05) return full
  return fitView([primaryRect(rects, preferred)], size)
}

export function revealRect(rect: Rect, size: { width: number; height: number }, offset: Point, scale: number, padding = 48): Point {
  const paddingX = Math.min(padding, size.width / 4)
  const paddingY = Math.min(padding, size.height / 4)
  const screen = { x: offset.x + rect.x * scale, y: offset.y + rect.y * scale, width: rect.width * scale, height: rect.height * scale }
  const availableWidth = Math.max(1, size.width - paddingX * 2)
  const availableHeight = Math.max(1, size.height - paddingY * 2)
  let x = offset.x
  let y = offset.y
  if (screen.width > availableWidth) x = size.width / 2 - (rect.x + rect.width / 2) * scale
  else if (screen.x < paddingX) x += paddingX - screen.x
  else if (screen.x + screen.width > size.width - paddingX) x -= screen.x + screen.width - (size.width - paddingX)
  if (screen.height > availableHeight) y = size.height / 2 - (rect.y + rect.height / 2) * scale
  else if (screen.y < paddingY) y += paddingY - screen.y
  else if (screen.y + screen.height > size.height - paddingY) y -= screen.y + screen.height - (size.height - paddingY)
  return { x, y }
}

export function centerRect(rect: Rect, size: { width: number; height: number }, scale: number, insets: ViewportInsets = {}): Point {
  const left = Math.min(size.width, Math.max(0, insets.left ?? 0))
  const right = Math.max(left, size.width - Math.max(0, insets.right ?? 0))
  const top = Math.min(size.height, Math.max(0, insets.top ?? 0))
  const bottom = Math.max(top, size.height - Math.max(0, insets.bottom ?? 0))
  return {
    x: (left + right) / 2 - (rect.x + rect.width / 2) * scale,
    y: (top + bottom) / 2 - (rect.y + rect.height / 2) * scale,
  }
}

/** Frames a node and its fixed-size side editor as one centered visual group. */
export function fitSideEditorView(rect: Rect, size: { width: number; height: number }): { offset: Point; scale: number } {
  const gap = 16
  const horizontalMargin = Math.min(80, size.width * 0.12)
  const verticalMargin = Math.min(112, size.height * 0.2)
  let panelWidth = 300
  let scale = 1
  for (let index = 0; index < 2; index += 1) {
    const widthScale = (size.width - horizontalMargin - panelWidth - gap) / Math.max(1, rect.width)
    const heightScale = (size.height - verticalMargin) / Math.max(1, rect.height)
    scale = Math.max(0.05, Math.min(1, widthScale, heightScale))
    panelWidth = Math.min(360, Math.max(300, rect.width * scale * 0.82))
  }
  const nodeWidth = rect.width * scale
  const nodeHeight = rect.height * scale
  const panelHeight = Math.min(Math.max(280, nodeHeight + 40), Math.max(1, size.height - 32))
  const groupWidth = panelWidth + gap + nodeWidth
  const groupHeight = Math.max(nodeHeight, panelHeight)
  const groupLeft = Math.max(16, (size.width - groupWidth) / 2)
  const availableTop = Math.max(16, size.height - groupHeight - 16)
  const groupTop = Math.min(Math.max(64, (size.height - groupHeight) / 2), availableTop)
  return {
    scale,
    offset: {
      x: groupLeft + panelWidth + gap - rect.x * scale,
      y: groupTop - rect.y * scale,
    },
  }
}

/** Maps a screen click into an iframe viewport. Slides are CSS-scaled, so visual offsets are not layout coordinates. */
export function iframeViewportPoint(
  frame: { clientWidth: number; clientHeight: number; clientLeft?: number; clientTop?: number },
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): Point {
  const scaleX = rect.width / Math.max(frame.clientWidth, 1)
  const scaleY = rect.height / Math.max(frame.clientHeight, 1)
  return {
    x: (clientX - rect.left) / scaleX - (frame.clientLeft ?? 0),
    y: (clientY - rect.top) / scaleY - (frame.clientTop ?? 0),
  }
}
