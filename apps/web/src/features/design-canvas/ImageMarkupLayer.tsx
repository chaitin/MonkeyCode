import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { CanvasPoint, ImageCanvasNode, ImageMarkup } from '@monkeyai/protocol'
import { applyMarkupStyle, brushFromPoints, eraseMarkups, hitTestHandle, hitTestMarkup, markupBounds, markupHandles, markupSizePx, markupStrokePixels, markupTextInk, moveMarkup, newMarkupId, resizeMarkup, shapeFromDrag, textMarkupAt, type MarkupHandle, type MarkupTool } from './image-markups.ts'

const MARKUP_SHAPES: Array<{ id: Extract<MarkupTool, 'rectangle' | 'ellipse' | 'line' | 'arrow'>; label: string }> = [
  { id: 'rectangle', label: '矩形' },
  { id: 'ellipse', label: '椭圆' },
  { id: 'line', label: '直线' },
  { id: 'arrow', label: '箭头' },
]

function MarkupIcon({ name }: { name: 'brush' | 'shapes' | 'text' | 'rectangle' | 'ellipse' | 'line' | 'arrow' | 'erase' }) {
  return <svg className="design-markup-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === 'brush' && <path d="M3 13.2c1.4-2.6 2.4-4 4.6-4 1.5 0 2 .9 3.2.9 1.3 0 2-1.3 2.7-2.6M9.2 3.4l3.2 3.2M8.6 4.2 10 2.8a1 1 0 0 1 1.4 0l.8.8a1 1 0 0 1 0 1.4L10.8 6.4" />}
    {name === 'shapes' && <><rect x="2.2" y="2.2" width="7" height="7" rx="1" /><circle cx="10.2" cy="10.2" r="3.4" /></>}
    {name === 'text' && <path d="M3.2 4.2h9.6M8 4.2v8.2" />}
    {name === 'erase' && <><path d="M3.2 10.6 8.6 5.2l3.1 3.1-5.4 5.4H3.8z" /><path d="M2.6 13.6h10.8" /></>}
    {name === 'rectangle' && <rect x="2.5" y="3.5" width="11" height="9" rx="1" />}
    {name === 'ellipse' && <ellipse cx="8" cy="8" rx="5.5" ry="3.8" />}
    {name === 'line' && <path d="M3 12.5 13 3.5" />}
    {name === 'arrow' && <path d="M3 12.5 13 3.5M8.2 3.5H13V8.3" />}
  </svg>
}
const isShapeTool = (tool: MarkupTool): tool is typeof MARKUP_SHAPES[number]['id'] => MARKUP_SHAPES.some(shape => shape.id === tool)

interface DragState {
  pointerId: number
  kind: 'draw' | 'move' | 'resize'
  id: string
  handle?: MarkupHandle
  origin?: ImageMarkup
  start: CanvasPoint
  points: CanvasPoint[]
  moved: boolean
}

function sameMarkup(left: ImageMarkup | undefined, right: ImageMarkup | undefined): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

export function ImageMarkupLayer({ node, scale, draftEpoch = 0, interactive, tool, color, size, selectedId, liveStyle, pointAt, onSelect, onCommit }: {
  node: ImageCanvasNode
  scale: number
  draftEpoch?: number
  interactive: boolean
  tool: MarkupTool
  color: string
  size: number
  selectedId: string | null
  liveStyle?: { color: string; size: number }
  pointAt(event: Pick<PointerEvent, 'clientX' | 'clientY'>): CanvasPoint
  onSelect(id: string | null): void
  onCommit(markups: ImageMarkup[], selectId?: string | null): void
}) {
  const [draft, setDraft] = useState<ImageMarkup | null>(null)
  const [erasePreview, setErasePreview] = useState<ImageMarkup[] | null>(null)
  const [eraseCursor, setEraseCursor] = useState<CanvasPoint | null>(null)
  const eraseCommitted = useRef(false)
  const [cursor, setCursor] = useState<CanvasPoint | null>(null)
  const [editor, setEditor] = useState<{ id: string; point: CanvasPoint; original?: string } | null>(null)
  const [editorText, setEditorText] = useState('')
  const drag = useRef<DragState | null>(null)
  const pointAtRef = useRef(pointAt)
  const onSelectRef = useRef(onSelect)
  const onCommitRef = useRef(onCommit)
  const markupsRef = useRef(node.markups ?? [])
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const cancelEditor = useRef(false)
  pointAtRef.current = pointAt
  onSelectRef.current = onSelect
  onCommitRef.current = onCommit
  markupsRef.current = node.markups ?? []
  const markups = node.markups ?? []
  const baseMarks = erasePreview ?? (draft ? markups.some(mark => mark.id === draft.id) ? markups.map(mark => mark.id === draft.id ? draft : mark) : [...markups, draft] : markups)
  const visible = baseMarks
    .map(mark => liveStyle && mark.id === selectedId ? applyMarkupStyle(mark, liveStyle.color, liveStyle.size, node.width, node.height) : mark)
  const selected = visible.find(mark => mark.id === selectedId)
  const viewScale = Math.max(scale, 0.05)
  const screenStroke = (fraction: number) => markupStrokePixels(fraction, node.width, node.height) / viewScale
  const handleRadius = 6 / viewScale

  useEffect(() => { if (!interactive) { setDraft(null); setEditor(null); setCursor(null) } }, [interactive, node.id])
  useEffect(() => { setDraft(null); setErasePreview(null); setEraseCursor(null); drag.current = null }, [draftEpoch])
  useEffect(() => { if (eraseCommitted.current) { setErasePreview(null); eraseCommitted.current = false } }, [node.markups])
  useEffect(() => { if (draft && node.markups?.some(mark => mark.id === draft.id)) setDraft(null) }, [draft, node.markups])
  useEffect(() => { if (editor) editorRef.current?.focus() }, [editor])

  useEffect(() => {
    const tracked = (event: PointerEvent) => drag.current?.pointerId === event.pointerId ? drag.current : null
    const onMove = (event: PointerEvent) => {
      const current = tracked(event)
      if (!current) return
      event.preventDefault()
      const point = pointAtRef.current(event)
      current.moved ||= Math.hypot((point.x - current.start.x) * node.width, (point.y - current.start.y) * node.height) > 2
      if (current.kind === 'draw' && tool === 'erase') {
        current.points.push(point)
        setEraseCursor(point)
        setErasePreview(eraseMarkups(markupsRef.current, current.points, size / 2 / viewScale, node.width, node.height, 1 / viewScale))
      } else if (current.kind === 'draw' && tool === 'brush') {
        current.points.push(point)
        setDraft(brushFromPoints(current.points, color, size, node.width, node.height, current.id) ?? null)
      } else if (current.kind === 'draw' && (tool === 'rectangle' || tool === 'ellipse' || tool === 'line' || tool === 'arrow')) {
        setDraft(shapeFromDrag(tool, current.start, point, color, size, node.width, node.height, current.id) ?? null)
      } else if (current.kind === 'move' && current.origin) {
        setDraft(moveMarkup(current.origin, point.x - current.start.x, point.y - current.start.y) ?? current.origin)
      } else if (current.kind === 'resize' && current.origin && current.handle) {
        setDraft(resizeMarkup(current.origin, current.handle, point) ?? current.origin)
      }
    }
    const onUp = (event: PointerEvent) => {
      const current = tracked(event)
      if (!current) return
      drag.current = null
      if (event.type === 'pointercancel') { setDraft(null); return }
      const point = pointAtRef.current(event)
      let next: ImageMarkup | undefined
      if (current.kind === 'draw' && tool === 'erase') {
        const result = eraseMarkups(markupsRef.current, current.points.length ? current.points : [current.start], size / 2 / viewScale, node.width, node.height, 1 / viewScale)
        setEraseCursor(null)
        if (JSON.stringify(result) === JSON.stringify(markupsRef.current)) { setErasePreview(null); return }
        eraseCommitted.current = true
        setErasePreview(result)
        onCommitRef.current(result, null)
        return
      }
      if (current.kind === 'draw' && tool === 'brush') next = brushFromPoints(current.points.length ? current.points : [current.start], color, size, node.width, node.height, current.id)
      else if (current.kind === 'draw' && (tool === 'rectangle' || tool === 'ellipse' || tool === 'line' || tool === 'arrow')) next = shapeFromDrag(tool, current.start, point, color, size, node.width, node.height, current.id)
      else if (current.kind === 'move' && current.origin && current.moved) next = moveMarkup(current.origin, point.x - current.start.x, point.y - current.start.y)
      else if (current.kind === 'resize' && current.origin && current.handle) next = resizeMarkup(current.origin, current.handle, point)
      if (!next || sameMarkup(next, current.origin)) { setDraft(null); return }
      setDraft(next)
      const without = markupsRef.current.filter(mark => mark.id !== next.id && mark.id !== current.origin?.id)
      onCommitRef.current([...without, next], next.id)
    }
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    return () => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
    }
  }, [color, node.height, node.width, scale, size, tool])

  const beginEdit = (point: CanvasPoint, existing?: ImageMarkup) => {
    if (existing?.kind === 'text') {
      setEditor({ id: existing.id, point: { x: existing.x, y: existing.y }, original: existing.text })
      setEditorText(existing.text)
      onSelect(existing.id)
      return
    }
    const id = newMarkupId()
    setEditor({ id, point })
    setEditorText('')
    onSelect(id)
  }

  const commitEditor = () => {
    if (cancelEditor.current) { cancelEditor.current = false; setEditor(null); return }
    if (!editor) return
    const text = editorText.replace(/[\u0000-\u001f]/g, ' ').trim()
    const current = markupsRef.current
    const existing = current.find(mark => mark.id === editor.id)
    setEditor(null)
    if (!text) {
      if (existing) onCommitRef.current(current.filter(mark => mark.id !== editor.id), null)
      else onSelectRef.current(null)
      return
    }
    const fontPx = existing?.kind === 'text' ? existing.fontSize * node.height : size
    const next = textMarkupAt(existing?.kind === 'text' ? { x: existing.x, y: existing.y } : editor.point, text, existing?.color ?? color, fontPx, node.width, node.height, editor.id)
    if (!next) return
    const kept = existing?.kind === 'text' ? { ...next, x: existing.x, y: existing.y, width: existing.width, height: existing.height, fontSize: existing.fontSize, fontWeight: existing.fontWeight } : next
    onCommitRef.current([...current.filter(mark => mark.id !== editor.id), kept], kept.id)
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!interactive || editor) return
    event.preventDefault()
    event.stopPropagation()
    const point = pointAt(event)
    const current = markups.find(mark => mark.id === selectedId)
    const handle = current ? hitTestHandle(current, point, node.width, node.height, handleRadius + 4 / viewScale) : null
    if (current && handle) {
      drag.current = { pointerId: event.pointerId, kind: 'resize', id: current.id, handle, origin: current, start: point, points: [], moved: false }
      return
    }
    if (tool === 'erase') {
      drag.current = { pointerId: event.pointerId, kind: 'draw', id: 'erase', start: point, points: [point], moved: false }
      setEraseCursor(point)
      setErasePreview(eraseMarkups(markups, [point], size / 2 / viewScale, node.width, node.height, 1 / viewScale))
      return
    }
    if (tool === 'text') { beginEdit(point, markups.find(mark => mark.id === hitTestMarkup(markups, point, node.width, node.height))); return }
    if (tool !== 'brush') {
      const hit = hitTestMarkup(markups, point, node.width, node.height)
      const target = markups.find(mark => mark.id === hit)
      if (target) {
        onSelect(hit)
        drag.current = { pointerId: event.pointerId, kind: 'move', id: target.id, origin: target, start: point, points: [], moved: false }
        return
      }
    }
    const id = newMarkupId()
    drag.current = { pointerId: event.pointerId, kind: 'draw', id, start: point, points: [point], moved: false }
    if (tool === 'brush') setDraft(brushFromPoints([point], color, size, node.width, node.height, id) ?? null)
  }

  const editing = editor ? visible.find(mark => mark.id === editor.id) : undefined
  const editorBox = editor && editing?.kind === 'text'
    ? editing
    : editor ? textMarkupAt(editor.point, editorText || '文字', color, size, node.width, node.height, editor.id) : undefined
  return <div className={'design-canvas-markups' + (interactive ? ' is-editing' : '') + (interactive && tool !== 'select' && tool !== 'text' ? ' is-drawing' : '') + (interactive && tool === 'text' ? ' is-text' : '')} aria-label="图片标注" onPointerDown={onPointerDown} onDoubleClick={event => {
    if (!interactive) return
    event.preventDefault(); event.stopPropagation()
    const point = pointAt(event)
    const hit = markups.find(mark => mark.id === hitTestMarkup(markups, point, node.width, node.height))
    if (hit?.kind === 'text') beginEdit(point, hit)
  }} onPointerMove={event => { if (!interactive || drag.current) return; const point = pointAt(event); if (tool === 'brush') setCursor(point); if (tool === 'erase') setEraseCursor(point) }} onPointerLeave={() => { setCursor(null); if (!drag.current) setEraseCursor(null) }}>
    <svg viewBox={`0 0 ${node.width} ${node.height}`} preserveAspectRatio="none" aria-hidden="true">
      {visible.map(mark => {
        if (mark.kind === 'text') return null
        const stroke = mark.kind === 'brush' ? screenStroke(mark.size) : screenStroke(mark.strokeWidth)
        if (mark.kind === 'brush') return mark.points.length === 1
          ? <circle key={mark.id} cx={mark.points[0]!.x * node.width} cy={mark.points[0]!.y * node.height} r={stroke / 2} fill={mark.color} opacity={mark.opacity} />
          : <polyline key={mark.id} points={mark.points.map(point => `${point.x * node.width},${point.y * node.height}`).join(' ')} fill="none" stroke={mark.color} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" opacity={mark.opacity} />
        if (mark.kind === 'rectangle') return <rect key={mark.id} x={mark.x * node.width} y={mark.y * node.height} width={mark.width * node.width} height={mark.height * node.height} fill="none" stroke={mark.color} strokeWidth={stroke} />
        if (mark.kind === 'ellipse') return <ellipse key={mark.id} cx={(mark.x + mark.width / 2) * node.width} cy={(mark.y + mark.height / 2) * node.height} rx={Math.abs(mark.width) * node.width / 2} ry={Math.abs(mark.height) * node.height / 2} fill="none" stroke={mark.color} strokeWidth={stroke} />
        const x2 = (mark.x + mark.width) * node.width
        const y2 = (mark.y + mark.height) * node.height
        return <g key={mark.id} stroke={mark.color} strokeWidth={stroke} fill="none" strokeLinecap="round" strokeLinejoin="round">
          <line x1={mark.x * node.width} y1={mark.y * node.height} x2={x2} y2={y2} />
          {mark.kind === 'arrow' && <polyline points={arrowPoints(mark.x * node.width, mark.y * node.height, x2, y2, Math.max(12 / viewScale, stroke * 3.5))} />}
        </g>
      })}
      {interactive && selected && selected.id !== editor?.id && <MarkupSelection mark={selected} width={node.width} height={node.height} scale={scale} />}
      {interactive && tool === 'brush' && cursor && !draft && <circle cx={cursor.x * node.width} cy={cursor.y * node.height} r={size / 2 / viewScale} fill="none" stroke={color} strokeWidth={1 / viewScale} opacity={0.8} />}
      {interactive && tool === 'erase' && eraseCursor && <circle cx={eraseCursor.x * node.width} cy={eraseCursor.y * node.height} r={size / 2 / viewScale} fill="rgb(255 255 255 / 0.35)" stroke="#111" strokeWidth={1 / viewScale} />}
    </svg>
    {visible.filter(mark => mark.kind === 'text' && mark.id !== editor?.id).map(mark => mark.kind === 'text' ? <MarkupText key={mark.id} mark={mark} width={node.width} height={node.height} /> : null)}
    {interactive && editor && editorBox?.kind === 'text' && <div className="design-canvas-markup-editor" style={textFrame(editorBox, node.width, node.height)} onPointerDown={event => { event.stopPropagation(); editorRef.current?.focus() }}>
      <textarea ref={editorRef} className="design-canvas-markup-editor-field" aria-label="标注文字" rows={1} maxLength={200} value={editorText} placeholder="输入文字" style={textField(editorBox, node.height, editorText || '输入文字')} onPointerDown={event => event.stopPropagation()} onChange={event => setEditorText(event.target.value)} onBlur={commitEditor} onKeyDown={event => {
        event.stopPropagation()
        if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.blur() }
        if (event.key === 'Escape') { event.preventDefault(); cancelEditor.current = true; setEditor(null); if (!editor.original) onSelect(null) }
      }} />
    </div>}
  </div>
}

function arrowPoints(x1: number, y1: number, x2: number, y2: number, length: number): string {
  const angle = Math.atan2(y2 - y1, x2 - x1)
  const spread = Math.PI / 7
  const left = { x: x2 - length * Math.cos(angle - spread), y: y2 - length * Math.sin(angle - spread) }
  const right = { x: x2 - length * Math.cos(angle + spread), y: y2 - length * Math.sin(angle + spread) }
  return `${left.x},${left.y} ${x2},${y2} ${right.x},${right.y}`
}

function textFrame(mark: { x: number; y: number; width: number; height: number }, width: number, height: number): CSSProperties {
  return { left: mark.x * width, top: mark.y * height, width: Math.max(mark.width * width, 1), height: Math.max(mark.height * height, 1) }
}

function textField(mark: { color: string; fontSize: number; fontWeight: number }, height: number, sample: string): CSSProperties {
  const fontPx = mark.fontSize * height
  return { marginLeft: markupTextInk(fontPx, mark.fontWeight, sample).left, color: mark.color, fontSize: fontPx, height: fontPx, fontWeight: mark.fontWeight }
}

function MarkupText({ mark, width, height }: { mark: Extract<ImageMarkup, { kind: 'text' }>; width: number; height: number }) {
  return <div className="design-canvas-markup-text" style={textFrame(mark, width, height)}><span style={textField(mark, height, mark.text)}>{mark.text}</span></div>
}

function MarkupSelection({ mark, width, height, scale }: { mark: ImageMarkup; width: number; height: number; scale: number }) {
  const bounds = markupBounds(mark)
  const stroke = 1.5 / Math.max(scale, 0.05)
  return <g>
    <rect x={bounds.x * width} y={bounds.y * height} width={Math.max(bounds.width * width, 1)} height={Math.max(bounds.height * height, 1)} fill="none" stroke="#2563eb" strokeWidth={stroke} />
    {markupHandles(mark).map(handle => <circle key={handle.handle} cx={handle.x * width} cy={handle.y * height} r={5 / Math.max(scale, 0.05)} fill="#fff" stroke="#2563eb" strokeWidth={stroke} />)}
  </g>
}

export function ImageMarkupToolbar({ tool, color, size, sizingText, disabled, canDelete, canClear, onTool, onColor, onColorCommit, onSize, onSizeCommit, onDelete, onClear, onDone }: {
  tool: MarkupTool
  color: string
  size: number
  sizingText: boolean
  disabled?: boolean
  canDelete: boolean
  canClear: boolean
  onTool(tool: MarkupTool): void
  onColor(color: string): void
  onColorCommit(color: string): void
  onSize(size: number): void
  onSizeCommit(): void
  onDelete(): void
  onClear(): void
  onDone(): void
}) {
  return <>
    <button type="button" className={tool === 'brush' ? 'is-active' : undefined} aria-pressed={tool === 'brush'} disabled={disabled} onClick={() => onTool('brush')}><MarkupIcon name="brush" />画笔</button>
    <ShapeToolButton tool={tool} disabled={disabled} onTool={onTool} />
    <button type="button" className={tool === 'text' ? 'is-active' : undefined} aria-pressed={tool === 'text'} disabled={disabled} onClick={() => onTool('text')}><MarkupIcon name="text" />文字</button>
    <button type="button" className={tool === 'erase' ? 'is-active' : undefined} aria-pressed={tool === 'erase'} disabled={disabled} title="擦掉经过的笔画、图形和文字" onClick={() => onTool('erase')}><MarkupIcon name="erase" />橡皮</button>
    <span className="design-canvas-image-toolbar-divider" />
    <label className="design-markup-color"><input aria-label="标注颜色" type="color" value={color} disabled={disabled} onInput={event => onColor(event.currentTarget.value)} onChange={event => onColorCommit(event.currentTarget.value)} /></label>
    <label className="design-markup-size"><span>{sizingText ? '字号' : '粗细'} {Math.round(size)}</span><input aria-label={sizingText ? '标注字号' : '标注粗细'} type="range" min={sizingText ? 12 : 2} max={sizingText ? 96 : 64} step="1" value={size} disabled={disabled} onChange={event => onSize(Number(event.target.value))} onPointerUp={onSizeCommit} onKeyUp={event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') onSizeCommit() }} /></label>
    <button type="button" disabled={disabled || !canDelete} onClick={onDelete}>删除</button>
    <button type="button" disabled={disabled || !canClear} onClick={onClear}>清空</button>
    <button type="button" className="is-exit" onClick={onDone}>完成</button>
  </>
}

function ShapeToolButton({ tool, disabled, onTool }: { tool: MarkupTool; disabled?: boolean; onTool(tool: MarkupTool): void }) {
  const button = useRef<HTMLButtonElement>(null)
  const closeTimer = useRef<number>(undefined)
  const [open, setOpen] = useState(false)
  const [menuStyle, setMenuStyle] = useState<CSSProperties>()
  const active = isShapeTool(tool)
  const place = () => {
    const rect = button.current?.getBoundingClientRect()
    if (!rect) return
    const below = window.innerHeight - rect.bottom > 160
    setMenuStyle(below
      ? { left: rect.left, top: rect.bottom + 6 }
      : { left: rect.left, top: rect.top - 6, transform: 'translateY(-100%)' })
  }
  const show = () => { window.clearTimeout(closeTimer.current); place(); setOpen(true) }
  const hide = () => { closeTimer.current = window.setTimeout(() => setOpen(false), 140) }
  return <>
    <button ref={button} type="button" className={active ? 'is-active' : undefined} aria-pressed={active} aria-expanded={open} aria-haspopup="menu" disabled={disabled} title="悬停选择矩形、椭圆、直线或箭头" onPointerEnter={show} onPointerLeave={hide} onClick={() => onTool(active ? tool : 'rectangle')}><MarkupIcon name="shapes" />图形</button>
    {open && createPortal(<div className="design-markup-shape-menu" role="menu" aria-label="基础图形" style={menuStyle} onPointerEnter={show} onPointerLeave={hide} onPointerDown={event => event.stopPropagation()}>
      {MARKUP_SHAPES.map(shape => <button key={shape.id} type="button" role="menuitemradio" aria-label={shape.label} title={shape.label} aria-checked={tool === shape.id} className={tool === shape.id ? 'is-active' : undefined} onClick={() => { onTool(shape.id); setOpen(false) }}><MarkupIcon name={shape.id} /></button>)}
    </div>, document.body)}
  </>
}
