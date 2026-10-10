import type { CanvasBezierAnchor, CanvasPoint } from '@monkeyai/protocol'

export function mirrorHandle(anchor: CanvasPoint, handle: CanvasPoint): CanvasPoint {
  return { x: anchor.x * 2 - handle.x, y: anchor.y * 2 - handle.y }
}

export function moveBezierAnchor(anchor: CanvasBezierAnchor, point: CanvasPoint): CanvasBezierAnchor {
  const dx = point.x - anchor.point.x, dy = point.y - anchor.point.y
  const move = (value: CanvasPoint | undefined) => value ? { x: value.x + dx, y: value.y + dy } : undefined
  return { point, ...(anchor.handleIn ? { handleIn: move(anchor.handleIn)! } : {}), ...(anchor.handleOut ? { handleOut: move(anchor.handleOut)! } : {}) }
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
