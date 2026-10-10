import type { CanvasBezierAnchor, CanvasPoint } from '@monkeyai/protocol'

export function mirrorHandle(anchor: CanvasPoint, handle: CanvasPoint): CanvasPoint {
  return { x: anchor.x * 2 - handle.x, y: anchor.y * 2 - handle.y }
}

export function moveBezierAnchor(anchor: CanvasBezierAnchor, point: CanvasPoint): CanvasBezierAnchor {
  const dx = point.x - anchor.point.x, dy = point.y - anchor.point.y
  const move = (value: CanvasPoint | undefined) => value ? { x: value.x + dx, y: value.y + dy } : undefined
  return { point, ...(anchor.handleIn ? { handleIn: move(anchor.handleIn)! } : {}), ...(anchor.handleOut ? { handleOut: move(anchor.handleOut)! } : {}) }
}

/** 与抠图服务校验一致：手柄可以出界，但不能超出可接受范围。 */
export function clampHandle(point: CanvasPoint): CanvasPoint {
  return { x: Math.min(5, Math.max(-4, point.x)), y: Math.min(5, Math.max(-4, point.y)) }
}

/** 屏幕像素。盖住节点边框，并让贴边点击能落到 0 或 1。 */
export const PEN_EDGE_GUTTER = 28

export function snapEdgeAnchor(point: CanvasPoint, width: number, height: number, scale: number, slop = 8): CanvasPoint {
  const clamped = { x: Math.min(1, Math.max(0, point.x)), y: Math.min(1, Math.max(0, point.y)) }
  const xSlop = slop / Math.max(1, width * scale)
  const ySlop = slop / Math.max(1, height * scale)
  return {
    x: clamped.x <= xSlop ? 0 : clamped.x >= 1 - xSlop ? 1 : clamped.x,
    y: clamped.y <= ySlop ? 0 : clamped.y >= 1 - ySlop ? 1 : clamped.y,
  }
}

/** 命中区伸出图片，边缘外侧的点击和已经拖出图片的手柄才点得到。坐标仍是图片归一化空间。 */
export function penOverlayFrame(node: { width: number; height: number }, scale: number, anchors: CanvasBezierAnchor[]) {
  const screenW = Math.max(1, node.width * scale)
  const screenH = Math.max(1, node.height * scale)
  let minX = -PEN_EDGE_GUTTER, minY = -PEN_EDGE_GUTTER, maxX = screenW + PEN_EDGE_GUTTER, maxY = screenH + PEN_EDGE_GUTTER
  for (const anchor of anchors) {
    for (const point of [anchor.point, anchor.handleIn, anchor.handleOut]) {
      if (!point) continue
      minX = Math.min(minX, point.x * screenW - PEN_EDGE_GUTTER)
      minY = Math.min(minY, point.y * screenH - PEN_EDGE_GUTTER)
      maxX = Math.max(maxX, point.x * screenW + PEN_EDGE_GUTTER)
      maxY = Math.max(maxY, point.y * screenH + PEN_EDGE_GUTTER)
    }
  }
  const hit = { x: minX / screenW, y: minY / screenH, width: (maxX - minX) / screenW, height: (maxY - minY) / screenH }
  return {
    hit,
    viewBox: `${hit.x} ${hit.y} ${hit.width} ${hit.height}`,
    style: { left: minX / scale, top: minY / scale, width: (maxX - minX) / scale, height: (maxY - minY) / scale },
  }
}

export function bezierPath(anchors: CanvasBezierAnchor[], closed: boolean): string {
  if (!anchors.length) return ''
  const commands = [`M ${anchors[0]!.point.x} ${anchors[0]!.point.y}`]
  const segments = closed ? anchors.length : anchors.length - 1
  for (let index = 0; index < segments; index++) {
    const start = anchors[index]!, end = anchors[(index + 1) % anchors.length]!
    const control1 = start.handleOut ?? start.point, control2 = end.handleIn ?? end.point
    commands.push(`C ${control1.x} ${control1.y} ${control2.x} ${control2.y} ${end.point.x} ${end.point.y}`)
  }
  if (closed) commands.push('Z')
  return commands.join(' ')
}
