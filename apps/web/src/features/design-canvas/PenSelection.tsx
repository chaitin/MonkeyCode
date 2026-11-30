/**
 * [INPUT]: 读取图片尺寸、贝塞尔锚点、缩放比例、窗口语言和画布指针坐标。
 * [OUTPUT]: 绘制钢笔路径和手柄，返回编辑后的锚点或请求闭合路径。
 * [POS]: 画布钢笔抠图的选区层，画布负责确认并执行抠图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import type { CanvasBezierAnchor, CanvasPoint, ImageCanvasNode } from '@monkeyai/protocol'
import { bezierPath, clampHandle, mirrorHandle, moveBezierAnchor, penOverlayFrame, snapEdgeAnchor } from './pen-geometry'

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
  const { t } = useTranslation()
  const drag = useRef<DragState | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const anchorsRef = useRef(anchors)
  const pointAtRef = useRef(pointAt)
  const onChangeRef = useRef(onChange)
  const onCloseRef = useRef(onClose)
  const closedRef = useRef(closed)
  anchorsRef.current = anchors
  pointAtRef.current = pointAt
  onChangeRef.current = onChange
  onCloseRef.current = onClose
  closedRef.current = closed
  const update = (index: number, anchor: CanvasBezierAnchor) => {
    const next = anchorsRef.current.map((value, current) => current === index ? anchor : value)
    anchorsRef.current = next
    onChangeRef.current(next)
  }
  // 手柄经常要拖出图片。捕获在椭圆上时，指针一离开 SVG 盒子，move 就不再冒泡，所以改在 window 捕获阶段跟踪。
  useEffect(() => {
    const tracked = (event: PointerEvent) => {
      const current = drag.current
      return current && current.pointerId === event.pointerId ? current : null
    }
    const onMove = (event: PointerEvent) => {
      const current = tracked(event)
      if (!current) return
      event.preventDefault(); event.stopPropagation()
      const raw = pointAtRef.current(event), point = clampHandle(raw), constrainedPoint = clampPoint(raw)
      current.moved ||= Math.hypot(event.clientX - current.clientX, event.clientY - current.clientY) > 2
      if (current.kind === 'anchor' && current.createHandles) {
        if (!current.moved) return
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
    const onUp = (event: PointerEvent) => {
      const current = tracked(event)
      if (!current) return
      event.preventDefault(); event.stopPropagation()
      drag.current = null
      if (event.type !== 'pointercancel' && current.kind === 'anchor' && current.index === 0 && !current.moved && anchorsRef.current.length >= 3 && !closedRef.current) onCloseRef.current()
    }
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    return () => {
      drag.current = null
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
    }
  }, [])
  const begin = (event: ReactPointerEvent<SVGElement>, index: number, kind: DragState['kind'], original: CanvasBezierAnchor) => {
    event.preventDefault(); event.stopPropagation()
    if (disabled || event.button !== 0) return
    try { svgRef.current?.setPointerCapture(event.pointerId) } catch { /* 窗口监听仍会继续跟踪 */ }
    const bare = !original.handleIn && !original.handleOut
    // 闭合后直角点没有手柄可抓，直接拖锚点就是拉手柄；按住 Alt 才移动锚点。闭合前仍是 Alt 拉手柄。
    const createHandles = kind === 'anchor' && (closed ? (bare ? !event.altKey : event.altKey) : event.altKey)
    drag.current = { pointerId: event.pointerId, index, kind, start: pointAt(event), original, clientX: event.clientX, clientY: event.clientY, moved: false, createHandles }
  }
  const add = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (closed || disabled || event.button !== 0) return
    const point = snapEdgeAnchor(pointAt(event), node.width, node.height, scale), anchor = { point }, next = [...anchorsRef.current, anchor]
    anchorsRef.current = next
    onChange(next)
    begin(event, next.length - 1, 'new', anchor)
  }
  const frame = penOverlayFrame(node, scale, anchors)
  const handleX = 6 / Math.max(1, node.width * scale), handleY = 6 / Math.max(1, node.height * scale)
  const handle = (index: number, kind: 'handleIn' | 'handleOut', anchor: CanvasBezierAnchor, point: CanvasPoint) => <>
    <line className="design-pen-handle-line" x1={anchor.point.x} y1={anchor.point.y} x2={point.x} y2={point.y} />
    <ellipse className="design-pen-handle-hit" cx={point.x} cy={point.y} rx={handleX * 1.8} ry={handleY * 1.8} onPointerDown={event => begin(event, index, kind, anchor)} />
    <ellipse className="design-pen-handle" cx={point.x} cy={point.y} rx={handleX * 0.75} ry={handleY * 0.75} />
  </>
  return <svg ref={svgRef} className="design-pen-overlay" style={frame.style} viewBox={frame.viewBox} preserveAspectRatio="none" aria-label={t('imageEdit.pen.path')} onPointerDown={add}>
    <rect className="design-pen-hitarea" x={frame.hit.x} y={frame.hit.y} width={frame.hit.width} height={frame.hit.height} />
    {anchors.length > 1 && <path className="design-pen-path" d={bezierPath(anchors, closed)} />}
    {anchors.map((anchor, index) => <g key={index}>
      {anchor.handleIn && handle(index, 'handleIn', anchor, anchor.handleIn)}
      {anchor.handleOut && handle(index, 'handleOut', anchor, anchor.handleOut)}
      <ellipse className={'design-pen-anchor' + (index === 0 ? ' is-first' : '')} cx={anchor.point.x} cy={anchor.point.y} rx={handleX} ry={handleY} onPointerDown={event => begin(event, index, 'anchor', anchor)} />
    </g>)}
  </svg>
}
