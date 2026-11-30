/**
 * [INPUT]: 依赖画布节点与视口、navigation-geometry、外观设置、界面语言及共享按钮。
 * [OUTPUT]: 提供 CanvasNavigation，展示缩放、小地图与设置，并通过回调更新视口。
 * [POS]: 画布内部的视图操作；不切换工作台工具，共用面板的关闭入口由外层负责。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { CanvasNode } from '@monkeyai/protocol'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut } from '@monkeyai/ui/components/dropdown-menu'

import { ExpandableIconButton } from '@/shared/ui/ExpandableIconButton'
import { CanvasSettingsButton, CanvasSettingsPanel } from './CanvasSettings'
import { bounds, fitSessionView, fitWebPageView, hitMinimapNode, nodeBounds, type Point, type Rect, type ViewportInsets } from './navigation-geometry'
import type { CanvasAppearance } from './canvas-appearance'
import { fitTextOverview } from './text-workflow'

const MINIMAP_WIDTH = 176
const MINIMAP_HEIGHT = 132
const MINIMAP_PADDING = 26

export function CanvasNavigation({ viewport, nodes, offset, scale, fitMode, fitRevision = 0, followNodeChanges = false, fitWebPages = false, fitInsets = {}, focusedNodeId, activeNodeIds, completedNodeIds, appearance, onAppearance, onView, onFocusNode, onClose }: {
  viewport: RefObject<HTMLDivElement | null>
  nodes: CanvasNode[]
  offset: Point
  scale: number
  fitMode: boolean
  fitRevision?: number
  followNodeChanges?: boolean
  fitWebPages?: boolean
  fitInsets?: ViewportInsets
  focusedNodeId?: string
  activeNodeIds?: ReadonlySet<string>
  completedNodeIds?: ReadonlySet<string>
  appearance: CanvasAppearance
  onAppearance(next: CanvasAppearance): void
  onView(offset: Point, scale: number, mode?: 'fit' | 'custom'): void
  onFocusNode?(nodeId: string): void
  onClose?(): void
}) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState(false)
  const [size, setSize] = useState({ width: 1, height: 1 })
  const [measured, setMeasured] = useState(false)
  const mapId = useId()
  const [hoverNodeId, setHoverNodeId] = useState<string>()
  const [dragProjection, setDragProjection] = useState<{ area: Rect; factor: number; origin: Point } | null>(null)
  const drag = useRef<{ id: number; start: Point; offset: Point; unitsX: number; unitsY: number; scale: number; hitNodeId?: string; panning: boolean } | null>(null)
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
  const mapNodes = useMemo(() => nodes.filter(node => !node.hidden).map(node => ({ id: node.id, zIndex: node.zIndex, rect: nodeBounds(node) })).sort((a, b) => a.zIndex - b.zIndex), [nodes])
  const rects = useMemo(() => mapNodes.map(node => node.rect), [mapNodes])
  const preferred = useMemo(() => {
    const node = focusedNodeId ? nodes.find(item => item.id === focusedNodeId && !item.hidden) : undefined
    return node ? nodeBounds(node) : undefined
  }, [focusedNodeId, nodes])
  const viewportReady = measured && size.width >= 64 && size.height >= 64
  const fitted = useRef('')
  // Selection and stacking do not change the fit. Follow geometry only during agent
  // updates, tracking local edits too so a later agent turn does not replay them.
  const fitNodes = [...mapNodes].sort((a, b) => a.id.localeCompare(b.id))
  const webPages = fitWebPages && mapNodes.length > 0 && nodes.filter(node => !node.hidden).every(node => node.type === 'html' && node.slideIndex === undefined)
  const view = useMemo(() => webPages
    ? fitWebPageView(rects, size, fitInsets)
    : fitTextOverview(nodes, rects, size, fitInsets, fitSessionView(rects, size, preferred, fitInsets)), [webPages, rects, size, fitInsets, nodes, preferred])
  const fitKey = JSON.stringify([size, fitNodes.map(node => node.id), fitRevision, webPages])
  const geometryKey = JSON.stringify(fitNodes.map(node => [node.id, node.rect]))
  const previousGeometry = useRef(geometryKey)
  useEffect(() => {
    const geometryChanged = previousGeometry.current !== geometryKey
    previousGeometry.current = geometryKey
    if (!fitMode) { fitted.current = ''; return }
    if ((fitted.current === fitKey && !(followNodeChanges && geometryChanged)) || !viewportReady || rects.length === 0) return
    fitted.current = fitKey
    onView(view.offset, view.scale)
  }, [fitMode, fitKey, followNodeChanges, geometryKey, onView, rects, view, viewportReady])
  const visible: Rect = { x: -offset.x / scale, y: -offset.y / scale, width: size.width / scale, height: size.height / scale }
  const area = dragProjection?.area ?? bounds([...rects, visible])
  const factor = dragProjection?.factor ?? Math.min((MINIMAP_WIDTH - MINIMAP_PADDING * 2) / Math.max(1, area.width), (MINIMAP_HEIGHT - MINIMAP_PADDING * 2) / Math.max(1, area.height))
  const origin = dragProjection?.origin ?? { x: (MINIMAP_WIDTH - area.width * factor) / 2, y: (MINIMAP_HEIGHT - area.height * factor) / 2 }
  const project = (r: Rect) => ({ x: origin.x + (r.x - area.x) * factor, y: origin.y + (r.y - area.y) * factor, width: r.width * factor, height: r.height * factor })
  const canvasPoint = (event: PointerEvent<SVGSVGElement>, box: DOMRect) => {
    const unitsX = MINIMAP_WIDTH / box.width / factor
    const unitsY = MINIMAP_HEIGHT / box.height / factor
    return {
      unitsX, unitsY,
      point: { x: area.x + (event.clientX - box.left) * unitsX - origin.x / factor, y: area.y + (event.clientY - box.top) * unitsY - origin.y / factor },
    }
  }
  const moveMap = (event: PointerEvent<SVGSVGElement>) => {
    event.stopPropagation()
    const current = drag.current
    if (!current || current.id !== event.pointerId) return
    const dx = event.clientX - current.start.x
    const dy = event.clientY - current.start.y
    if (!current.panning && Math.hypot(dx, dy) < 4) return
    current.panning = true
    setHoverNodeId(undefined)
    onView({ x: current.offset.x - dx * current.unitsX * current.scale, y: current.offset.y - dy * current.unitsY * current.scale }, current.scale, 'custom')
  }
  const endMap = (event: PointerEvent<SVGSVGElement>) => {
    event.stopPropagation()
    const current = drag.current
    if (current?.id !== event.pointerId) return
    if (event.type === 'pointerup') {
      const dx = event.clientX - current.start.x
      const dy = event.clientY - current.start.y
      if (current.panning || Math.hypot(dx, dy) >= 4) {
        current.panning = true
        onView({ x: current.offset.x - dx * current.unitsX * current.scale, y: current.offset.y - dy * current.unitsY * current.scale }, current.scale, 'custom')
      }
    }
    const focusId = event.type === 'pointerup' && !current.panning ? current.hitNodeId : undefined
    drag.current = null
    setDragProjection(null)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (focusId) onFocusNode?.(focusId)
  }
  const percent = useMemo(() => new Intl.NumberFormat(i18n.language, {
    style: 'percent', ...(scale < 0.01 ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: 0 }),
  }), [i18n.language, scale < 0.01])
  const zoomPercent = percent.format(scale)
  const zoomTo = (value: number) => {
    const next = Math.min(4, Math.max(Math.min(0.01, scale), value))
    onView({ x: size.width / 2 - (visible.x + visible.width / 2) * next, y: size.height / 2 - (visible.y + visible.height / 2) * next }, next, 'custom')
  }
  const fit = () => {
    if (size.width < 64 || size.height < 64) return
    fitted.current = fitKey
    onView(view.offset, view.scale, 'fit')
  }
  return <div className={`design-canvas-navigation${settings ? ' is-settings-open' : ''}`} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <div className="design-canvas-navigation-bar" role="toolbar" aria-label={t('canvasView.toolbar')}>
      <CanvasSettingsButton open={settings} onToggle={() => setSettings(value => !value)} />
      <ExpandableIconButton label={t('canvasView.minimap')} aria-label={t('canvasView.minimap')} aria-expanded={open} aria-controls={mapId} aria-pressed={open} onClick={() => setOpen(!open)}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6ZM9 3v15M15 6v15" /></svg>
      </ExpandableIconButton>
      <DropdownMenu>
        <DropdownMenuTrigger className="design-navigation-zoom" aria-label={t('canvasView.zoom', { percent: zoomPercent })}>
          <span>{zoomPercent}</span><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true"><path d="m3 4.5 3 3 3-3" /></svg>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top" sideOffset={10} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
          <DropdownMenuItem onClick={() => zoomTo(scale * 1.25)}>{t('canvasView.zoomIn')}<DropdownMenuShortcut>+</DropdownMenuShortcut></DropdownMenuItem>
          <DropdownMenuItem onClick={() => zoomTo(scale / 1.25)}>{t('canvasView.zoomOut')}<DropdownMenuShortcut>−</DropdownMenuShortcut></DropdownMenuItem>
          <DropdownMenuItem onClick={fit}>{t('canvasView.fit')}</DropdownMenuItem>
          <DropdownMenuSeparator />
          {[0.5, 1, 2].map(value => <DropdownMenuItem key={value} onClick={() => zoomTo(value)}>{t('canvasView.zoomTo', { percent: percent.format(value) })}</DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
      {onClose && <button type="button" aria-label={t('canvasView.close')} title={t('canvasView.close')} onClick={onClose}><svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3.5 3.5 7 7m0-7-7 7" /></svg></button>}
    </div>
    {settings && <CanvasSettingsPanel appearance={appearance} onChange={onAppearance} onClose={() => setSettings(false)} />}
    {open && <div id={mapId} className={'design-canvas-minimap' + (dragProjection ? ' is-dragging' : '') + (hoverNodeId && !dragProjection ? ' is-node-target' : '')}>
      <svg viewBox={`0 0 ${MINIMAP_WIDTH} ${MINIMAP_HEIGHT}`} tabIndex={0} role="group" aria-label={t('canvasView.mapHint')} onKeyDown={event => {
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
        const { unitsX, unitsY, point } = canvasPoint(event, box)
        const hitNodeId = hitMinimapNode(mapNodes, point, 4 / factor)
        const inside = point.x >= visible.x && point.x <= visible.x + visible.width && point.y >= visible.y && point.y <= visible.y + visible.height
        const jump = !hitNodeId && !inside
        const startOffset = jump ? { x: size.width / 2 - point.x * scale, y: size.height / 2 - point.y * scale } : offset
        drag.current = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, offset: startOffset, unitsX, unitsY, scale, hitNodeId, panning: false }
        setDragProjection({ area, factor, origin })
        event.currentTarget.setPointerCapture(event.pointerId)
        if (jump) onView(startOffset, scale, 'custom')
      }} onPointerMove={event => {
        if (drag.current) { moveMap(event); return }
        const box = event.currentTarget.getBoundingClientRect()
        const next = hitMinimapNode(mapNodes, canvasPoint(event, box).point, 4 / factor)
        setHoverNodeId(current => current === next ? current : next)
      }} onPointerLeave={() => { if (!drag.current) setHoverNodeId(undefined) }} onPointerUp={endMap} onPointerCancel={endMap} onLostPointerCapture={endMap}>
        <rect {...project(visible)} className="design-minimap-viewport" />
        {mapNodes.map(node => {
          const shape = project(node.rect)
          const active = activeNodeIds?.has(node.id) === true
          const completed = !active && completedNodeIds?.has(node.id) === true
          const state = active ? 'running' : completed ? 'completed' : node.id === focusedNodeId ? 'focused' : 'idle'
          const classes = `design-minimap-node is-${state}${node.id === hoverNodeId ? ' is-hover' : ''}`
          const radius = Math.min(3, shape.width / 5, shape.height / 5)
          return <g key={node.id} data-minimap-node={node.id} data-minimap-state={state}>
            {active && <rect {...shape} rx={radius} className="design-minimap-node-radar" />}
            <rect {...shape} rx={radius} className={classes} />
          </g>
        })}
      </svg>
    </div>}
  </div>
}
