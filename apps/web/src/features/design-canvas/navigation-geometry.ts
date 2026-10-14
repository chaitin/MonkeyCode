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

export function fitView(rects: Rect[], size: { width: number; height: number }, insets: ViewportInsets = {}): { offset: Point; scale: number } {
  if (!rects.length) return { offset: { x: size.width / 2, y: size.height / 2 }, scale: 1 }
  const content = bounds(rects)
  const left = Math.min(size.width / 2, Math.max(0, insets.left ?? 48))
  const right = Math.min(size.width / 2, Math.max(0, insets.right ?? 48))
  const top = Math.min(size.height / 2, Math.max(0, insets.top ?? 48))
  const bottom = Math.min(Math.max(0, size.height - top - 1), Math.max(0, insets.bottom ?? 48))
  const scale = Math.min(4, Math.max(1, size.width - left - right) / Math.max(1, content.width), Math.max(1, size.height - top - bottom) / Math.max(1, content.height))
  return { offset: { x: (left + size.width - right) / 2 - (content.x + content.width / 2) * scale, y: (top + size.height - bottom) / 2 - (content.y + content.height / 2) * scale }, scale }
}

/** Long web pages keep a readable width; their remaining content is reached by panning. */
export function fitWebPageView(rects: Rect[], size: { width: number; height: number }, insets: ViewportInsets = {}): { offset: Point; scale: number } {
  if (!rects.length) return fitView(rects, size, insets)
  const content = bounds(rects)
  const left = Math.min(size.width / 2, Math.max(0, insets.left ?? 48))
  const right = Math.min(size.width / 2, Math.max(0, insets.right ?? 48))
  const top = Math.min(size.height / 2, Math.max(0, insets.top ?? 48))
  const bottom = Math.min(Math.max(0, size.height - top - 1), Math.max(0, insets.bottom ?? 48))
  const scale = Math.min(4, Math.max(1, size.width - left - right) / Math.max(1, content.width))
  const visibleHeight = Math.min(content.height * scale, Math.max(1, size.height - top - bottom))
  return { offset: { x: (left + size.width - right) / 2 - (content.x + content.width / 2) * scale, y: (top + size.height - bottom - visibleHeight) / 2 - content.y * scale }, scale }
}

function primaryRect(rects: Rect[], preferred?: Rect): Rect {
  if (preferred && preferred.width > 0 && preferred.height > 0) return preferred
  return rects.reduce((best, rect) => rect.x < best.x - 0.5 || (Math.abs(rect.x - best.x) <= 0.5 && rect.y < best.y) ? rect : best)
}

/** One accidental giant must not pin the overview at 1% or force a zoom into a short sibling. */
function overviewRects(rects: Rect[]): Rect[] {
  if (rects.length < 2) return rects
  const sides = rects.map(rect => Math.max(rect.width, rect.height)).sort((a, b) => a - b)
  const median = sides[Math.floor((sides.length - 1) / 2)]!
  if (median < 1) return rects
  const typical = rects.filter(rect => Math.max(rect.width, rect.height) <= median * 12)
  return typical.length > 0 ? typical : rects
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

export function fitSessionView(rects: Rect[], size: { width: number; height: number }, preferred?: Rect, insets: ViewportInsets = {}): { offset: Point; scale: number } {
  if (rects.length === 0) return fitView(rects, size, insets)
  const content = overviewRects(rects)
  const full = fitView(content, size, insets)
  // Only a slide strip may pin zoom at the 1% floor. Then frame one item.
  // A runaway node, or any other composition, stays in the overview so a short sibling is not blown up to fill the viewport.
  if (full.scale > 0.05 || !isHorizontalStrip(content)) return full
  return fitView([primaryRect(content, preferred)], size, insets)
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

const SIDE_EDITOR_HEIGHT = 640 * 2 / 3

function sideEditorPanelSize(node: Pick<Rect, 'width' | 'height'>, size: { width: number; height: number }) {
  const stacked = size.width < 720
  const availableHeight = Math.max(1, size.height - 80)
  return {
    width: Math.min(360, Math.max(300, node.width * .82), Math.max(1, size.width - 32)),
    height: stacked ? Math.min(SIDE_EDITOR_HEIGHT, availableHeight * .62) : Math.min(availableHeight, Math.max(180, node.height)),
    stacked,
  }
}

/** 宽画布右侧对齐；窄画布下方堆叠，保留可滚动表单和固定确认区。 */
export function sideEditorPanelPlacement(node: Rect, size: { width: number; height: number }): Rect {
  const panel = sideEditorPanelSize(node, size)
  return {
    x: panel.stacked ? node.x + (node.width - panel.width) / 2 : node.x + node.width + 16,
    y: panel.stacked ? node.y + node.height + 16 : node.y,
    width: panel.width,
    height: panel.height,
  }
}

/** 将视频和可操作的侧边/堆叠面板整体居中，不改变节点比例或尺寸。 */
export function fitSideEditorView(rect: Rect, size: { width: number; height: number }): { offset: Point; scale: number } {
  const gap = 16
  const initialPanel = sideEditorPanelSize({ width: 0, height: 0 }, size)
  if (initialPanel.stacked) {
    const availableHeight = Math.max(1, size.height - 80)
    const scale = Math.min(4, Math.max(1, size.width - 32) / Math.max(1, rect.width), Math.max(1, availableHeight - initialPanel.height - gap) / Math.max(1, rect.height))
    const nodeWidth = rect.width * scale, nodeHeight = rect.height * scale
    const top = Math.max(64, (size.height - nodeHeight - gap - initialPanel.height) / 2)
    return { scale, offset: { x: (size.width - nodeWidth) / 2 - rect.x * scale, y: top - rect.y * scale } }
  }
  const horizontalMargin = Math.min(80, size.width * 0.12)
  const verticalMargin = Math.min(112, size.height * 0.2)
  let panelWidth = sideEditorPanelSize({ width: 0, height: 0 }, size).width
  let scale = 1
  for (let index = 0; index < 2; index += 1) {
    const widthScale = (size.width - horizontalMargin - panelWidth - gap) / Math.max(1, rect.width)
    const heightScale = Math.min(SIDE_EDITOR_HEIGHT, Math.max(1, size.height - verticalMargin)) / Math.max(1, rect.height)
    scale = Math.min(4, widthScale, heightScale)
    panelWidth = sideEditorPanelSize({ width: rect.width * scale, height: rect.height * scale }, size).width
  }
  const nodeWidth = rect.width * scale
  const nodeHeight = rect.height * scale
  const groupWidth = panelWidth + gap + nodeWidth
  const groupHeight = Math.max(nodeHeight, sideEditorPanelSize({ width: nodeWidth, height: nodeHeight }, size).height)
  const groupLeft = Math.max(16, (size.width - groupWidth) / 2)
  const availableTop = Math.max(16, size.height - groupHeight - 16)
  const groupTop = Math.min(Math.max(64, (size.height - groupHeight) / 2), availableTop)
  return {
    scale,
    offset: {
      x: groupLeft - rect.x * scale,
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
