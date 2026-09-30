import { useEffect, useId, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react'
import type { CanvasNode } from '@monkeyai/protocol'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut } from '@monkeyai/ui/components/dropdown-menu'

import { CanvasSettingsButton, CanvasSettingsPanel } from './CanvasSettings'
import { bounds, fitSessionView, nodeBounds, type Point, type Rect } from './navigation-geometry'
import type { CanvasAppearance } from './canvas-appearance'

export function CanvasNavigation({ viewport, nodes, offset, scale, fitMode, focusedNodeId, appearance, onAppearance, onView }: {
  viewport: RefObject<HTMLDivElement | null>
  nodes: CanvasNode[]
  offset: Point
  scale: number
  fitMode: boolean
  focusedNodeId?: string
  appearance: CanvasAppearance
  onAppearance(next: CanvasAppearance): void
  onView(offset: Point, scale: number, mode?: 'fit' | 'custom'): void
}) {
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState(false)
  const [size, setSize] = useState({ width: 1, height: 1 })
  const [measured, setMeasured] = useState(false)
  const mapId = useId()
  const [dragProjection, setDragProjection] = useState<{ area: Rect; factor: number; origin: Point } | null>(null)
  const drag = useRef<{ id: number; start: Point; offset: Point; unitsX: number; unitsY: number; scale: number } | null>(null)
  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const update = () => {
      setSize({ width: Math.max(1, element.clientWidth), height: Math.max(1, element.clientHeight) })
      setMeasured(true)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [viewport])
  const rects = useMemo(() => nodes.filter(node => !node.hidden).map(nodeBounds), [nodes])
  const preferred = useMemo(() => {
    const node = focusedNodeId ? nodes.find(item => item.id === focusedNodeId && !item.hidden) : undefined
    return node ? nodeBounds(node) : undefined
  }, [focusedNodeId, nodes])
  const viewportReady = measured && size.width >= 64 && size.height >= 64
  const fitted = useRef(false)
  useEffect(() => {
    if (!fitMode) { fitted.current = false; return }
    // A hidden or not-yet-laid-out pane reports ~0px. Fitting that locks zoom at the 1% floor.
    if (fitted.current || !viewportReady || rects.length === 0) return
    fitted.current = true
    const view = fitSessionView(rects, size, preferred)
    onView(view.offset, view.scale)
  }, [fitMode, onView, preferred, rects, size, viewportReady])
  const visible: Rect = { x: -offset.x / scale, y: -offset.y / scale, width: size.width / scale, height: size.height / scale }
  const area = dragProjection?.area ?? bounds([...rects, visible])
  const factor = dragProjection?.factor ?? Math.min(224 / Math.max(1, area.width), 144 / Math.max(1, area.height))
  const origin = dragProjection?.origin ?? { x: (248 - area.width * factor) / 2, y: (168 - area.height * factor) / 2 }
  const project = (r: Rect) => ({ x: origin.x + (r.x - area.x) * factor, y: origin.y + (r.y - area.y) * factor, width: r.width * factor, height: r.height * factor })
  const moveMap = (event: PointerEvent<SVGSVGElement>) => {
    event.stopPropagation()
    const current = drag.current
    if (!current || current.id !== event.pointerId) return
    onView({ x: current.offset.x - (event.clientX - current.start.x) * current.unitsX * current.scale, y: current.offset.y - (event.clientY - current.start.y) * current.unitsY * current.scale }, current.scale, 'custom')
  }
  const endMap = (event: PointerEvent<SVGSVGElement>) => {
    event.stopPropagation()
    if (drag.current?.id !== event.pointerId) return
    if (event.type === 'pointerup') moveMap(event)
    drag.current = null
    setDragProjection(null)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }
  const zoomTo = (value: number) => {
    const next = Math.min(4, Math.max(0.01, value))
    onView({ x: size.width / 2 - (visible.x + visible.width / 2) * next, y: size.height / 2 - (visible.y + visible.height / 2) * next }, next, 'custom')
  }
  const fit = () => {
    if (size.width < 64 || size.height < 64) return
    fitted.current = true
    const view = fitSessionView(rects, size, preferred)
    onView(view.offset, view.scale, 'fit')
  }
  return <div className={`design-canvas-navigation${settings ? ' is-settings-open' : ''}`} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <div className="design-canvas-navigation-bar" role="toolbar" aria-label="画布导航">
      <CanvasSettingsButton open={settings} onToggle={() => setSettings(value => !value)} />
      <span className="design-navigation-divider" />
      <button type="button" title="小地图" aria-label="小地图" aria-expanded={open} aria-controls={mapId} aria-pressed={open} onClick={() => setOpen(!open)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6ZM9 3v15M15 6v15" /></svg>
      </button>
      <span className="design-navigation-divider" />
      <DropdownMenu>
        <DropdownMenuTrigger className="design-navigation-zoom" aria-label={`缩放，当前 ${Math.round(scale * 100)}%`}>
          <span>{Math.round(scale * 100)}%</span><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true"><path d="m3 4.5 3 3 3-3" /></svg>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top" sideOffset={10} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
          <DropdownMenuItem onClick={() => zoomTo(scale * 1.25)}>放大<DropdownMenuShortcut>+</DropdownMenuShortcut></DropdownMenuItem>
          <DropdownMenuItem onClick={() => zoomTo(scale / 1.25)}>缩小<DropdownMenuShortcut>−</DropdownMenuShortcut></DropdownMenuItem>
          <DropdownMenuItem onClick={fit}>合适</DropdownMenuItem>
          <DropdownMenuSeparator />
          {[0.5, 1, 2].map(value => <DropdownMenuItem key={value} onClick={() => zoomTo(value)}>缩放至 {value * 100}%</DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    {settings && <CanvasSettingsPanel appearance={appearance} onChange={onAppearance} onClose={() => setSettings(false)} />}
    {open && <div id={mapId} className={'design-canvas-minimap' + (dragProjection ? ' is-dragging' : '')}>
      <svg viewBox="0 0 248 168" tabIndex={0} role="group" aria-label="画布小地图，拖动定位或使用方向键平移" onKeyDown={event => {
        const delta = { ArrowLeft: [-80, 0], ArrowRight: [80, 0], ArrowUp: [0, -80], ArrowDown: [0, 80] }[event.key]
        event.stopPropagation()
        if (delta) { event.preventDefault(); onView({ x: offset.x - delta[0]!, y: offset.y - delta[1]! }, scale, 'custom') }
        if (event.key === 'Escape') setOpen(false)
      }} onPointerDown={event => {
        event.stopPropagation()
        if (event.button !== 0 || drag.current) return
        event.preventDefault()
        event.currentTarget.focus()
        const box = event.currentTarget.getBoundingClientRect()
        const unitsX = 248 / box.width / factor, unitsY = 168 / box.height / factor
        const x = area.x + (event.clientX - box.left) * unitsX - origin.x / factor
        const y = area.y + (event.clientY - box.top) * unitsY - origin.y / factor
        const inside = x >= visible.x && x <= visible.x + visible.width && y >= visible.y && y <= visible.y + visible.height
        const startOffset = inside ? offset : { x: size.width / 2 - x * scale, y: size.height / 2 - y * scale }
        drag.current = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, offset: startOffset, unitsX, unitsY, scale }
        setDragProjection({ area, factor, origin })
        event.currentTarget.setPointerCapture(event.pointerId)
        if (!inside) onView(startOffset, scale, 'custom')
      }} onPointerMove={moveMap} onPointerUp={endMap} onPointerCancel={endMap} onLostPointerCapture={endMap}>
        {rects.map((rect, index) => <rect key={index} {...project(rect)} className="design-minimap-node" />)}
        <rect {...project(visible)} className="design-minimap-viewport" />
      </svg>
    </div>}
  </div>
}
