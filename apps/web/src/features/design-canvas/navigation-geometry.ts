import type { CanvasNode } from '@monkeyai/protocol'

export interface Point { x: number; y: number }
export interface Rect extends Point { width: number; height: number }

export function nodeBounds(node: CanvasNode): Rect {
  const angle = (node.type === 'image' ? node.rotation ?? 0 : 0) * Math.PI / 180
  const width = Math.abs(node.width * Math.cos(angle)) + Math.abs(node.height * Math.sin(angle))
  const height = Math.abs(node.width * Math.sin(angle)) + Math.abs(node.height * Math.cos(angle))
  return { x: node.x + (node.width - width) / 2, y: node.y + (node.height - height) / 2, width, height }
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
