import { useRef, type PointerEvent } from 'react'
import type { CanvasBezierAnchor, CanvasPoint, ImageCanvasNode } from '@monkeyai/protocol'
import { bezierPath, mirrorHandle, moveBezierAnchor } from './pen-geometry'

interface DragState {
  pointerId: number
  index: number
  kind: 'new' | 'anchor' | 'handleIn' | 'handleOut'
  start: CanvasPoint
  original: CanvasBezierAnchor
  clientX: number
  clientY: number
  moved: boolean
  createHandles: boolean
}

const clampPoint = (point: CanvasPoint): CanvasPoint => ({ x: Math.min(1, Math.max(0, point.x)), y: Math.min(1, Math.max(0, point.y)) })

export function PenSelection({ node, anchors, closed, scale, disabled, pointAt, onChange, onClose }: {
  node: ImageCanvasNode
  anchors: CanvasBezierAnchor[]
  closed: boolean
  scale: number
  disabled: boolean
  pointAt(event: Pick<PointerEvent, 'clientX' | 'clientY'>): CanvasPoint
  onChange(value: CanvasBezierAnchor[]): void
  onClose(): void
}) {
  const drag = useRef<DragState | null>(null)
  const anchorsRef = useRef(anchors)
  anchorsRef.current = anchors
  const update = (index: number, anchor: CanvasBezierAnchor) => {
    const next = anchorsRef.current.map((value, current) => current === index ? anchor : value)
    anchorsRef.current = next
    onChange(next)
  }
  const begin = (event: PointerEvent<SVGElement>, index: number, kind: DragState['kind'], original: CanvasBezierAnchor) => {
    event.preventDefault(); event.stopPropagation()
    if (disabled || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { pointerId: event.pointerId, index, kind, start: pointAt(event), original, clientX: event.clientX, clientY: event.clientY, moved: false, createHandles: kind === 'anchor' && event.altKey }
  }
  const add = (event: PointerEvent<SVGSVGElement>) => {
    if (closed || disabled || event.button !== 0) return
    const point = clampPoint(pointAt(event)), anchor = { point }, next = [...anchorsRef.current, anchor]
    anchorsRef.current = next
    onChange(next)
    begin(event, next.length - 1, 'new', anchor)
  }
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    event.preventDefault(); event.stopPropagation()
    const point = pointAt(event), constrainedPoint = clampPoint(point)
    current.moved ||= Math.hypot(event.clientX - current.clientX, event.clientY - current.clientY) > 2
    if (current.kind === 'anchor' && current.createHandles) {
      update(current.index, { ...current.original, handleOut: point, handleIn: mirrorHandle(current.original.point, point) })
    } else if (current.kind === 'anchor') update(current.index, moveBezierAnchor(current.original, constrainedPoint))
    else if (current.kind === 'new') {
      update(current.index, current.moved ? { point: current.original.point, handleOut: point, handleIn: mirrorHandle(current.original.point, point) } : current.original)
    } else {
      const opposite = current.kind === 'handleIn' ? 'handleOut' : 'handleIn'
      const next: CanvasBezierAnchor = { ...current.original, [current.kind]: point }
      if (!event.altKey) next[opposite] = mirrorHandle(current.original.point, point)
      update(current.index, next)
    }
  }
  const finish = (event: PointerEvent<SVGSVGElement>) => {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    event.preventDefault(); event.stopPropagation()
    if (current.kind === 'anchor' && current.index === 0 && !current.moved && anchors.length >= 3 && !closed) onClose()
    drag.current = null
  }
  const handleX = 6 / Math.max(1, node.width * scale), handleY = 6 / Math.max(1, node.height * scale)
  return <svg className="design-pen-overlay" viewBox="0 0 1 1" preserveAspectRatio="none" aria-label="钢笔抠图路径" onPointerDown={add} onPointerMove={move} onPointerUp={finish} onPointerCancel={() => { drag.current = null }}>
    <rect className="design-pen-hitarea" x="0" y="0" width="1" height="1" />
    {anchors.length > 1 && <path className="design-pen-path" d={bezierPath(anchors, closed)} />}
    {anchors.map((anchor, index) => <g key={index}>
      {anchor.handleIn && <><line className="design-pen-handle-line" x1={anchor.point.x} y1={anchor.point.y} x2={anchor.handleIn.x} y2={anchor.handleIn.y} /><ellipse className="design-pen-handle" cx={anchor.handleIn.x} cy={anchor.handleIn.y} rx={handleX * 0.75} ry={handleY * 0.75} onPointerDown={event => begin(event, index, 'handleIn', anchor)} /></>}
      {anchor.handleOut && <><line className="design-pen-handle-line" x1={anchor.point.x} y1={anchor.point.y} x2={anchor.handleOut.x} y2={anchor.handleOut.y} /><ellipse className="design-pen-handle" cx={anchor.handleOut.x} cy={anchor.handleOut.y} rx={handleX * 0.75} ry={handleY * 0.75} onPointerDown={event => begin(event, index, 'handleOut', anchor)} /></>}
      <ellipse className={'design-pen-anchor' + (index === 0 ? ' is-first' : '')} cx={anchor.point.x} cy={anchor.point.y} rx={handleX} ry={handleY} onPointerDown={event => begin(event, index, 'anchor', anchor)} />
    </g>)}
  </svg>
}
