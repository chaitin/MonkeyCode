import { useEffect, useId, useRef, useState, type ComponentProps, type PointerEvent } from 'react'
import { MermaidBlockNode } from 'markstream-react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Add01Icon, MinusSignIcon, Maximize01Icon, Cancel01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@monkeyai/ui/components/dialog'
import { fitDiagram, snapshotDiagram, zoomDiagram, type DiagramSnapshot, type DiagramTransform } from './diagram-viewport'
import './mermaid.css'

export function MermaidBlock(props: ComponentProps<typeof MermaidBlockNode>) {
  const prefix = useId().replace(/[^\w-]/g, '')
  const [diagram, setDiagram] = useState<DiagramSnapshot | null>(null)
  return <>
    <MermaidBlockNode {...props} onOpenModal={event => {
      props.onOpenModal?.(event)
      if (event.defaultPrevented || !event.svgElement) return
      event.preventDefault()
      setDiagram(snapshotDiagram(event.svgElement, prefix))
    }} />
    <Dialog open={diagram !== null} onOpenChange={open => { if (!open) setDiagram(null) }}>
      {diagram && <DiagramViewer diagram={diagram} />}
    </Dialog>
  </>
}

export function DiagramViewer({ diagram }: { diagram: DiagramSnapshot }) {
  const { t } = useTranslation()
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const [view, setView] = useState<DiagramTransform>({ x: 0, y: 0, scale: 1 })
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  const fitting = useRef(true)
  const size = () => ({ width: viewport?.clientWidth ?? 0, height: viewport?.clientHeight ?? 0 })
  const fit = () => { fitting.current = true; setView(fitDiagram(diagram, size())) }
  const zoom = (factor: number, point?: { x: number; y: number }, absolute = false) => {
    fitting.current = false
    const bounds = size()
    // Very large diagrams may need less than 1% to fit; never clamp them out of view.
    const minimum = Math.min(0.1, fitDiagram(diagram, bounds).scale)
    setView(previous => zoomDiagram(previous, Math.min(8, Math.max(minimum, absolute ? factor : previous.scale * factor)), point ?? { x: bounds.width / 2, y: bounds.height / 2 }))
  }
  useEffect(() => {
    const element = viewport
    if (!element) return
    const resize = () => {
      if (fitting.current) setView(fitDiagram(diagram, { width: element.clientWidth, height: element.clientHeight }))
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    return () => observer.disconnect()
  }, [diagram, viewport])
  useEffect(() => {
    const element = viewport
    if (!element) return
    // React's delegated wheel listener is passive; the viewer owns this gesture.
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1)
      zoom(Math.exp(-Math.max(-100, Math.min(100, delta)) * 0.01), { x: event.clientX - rect.left, y: event.clientY - rect.top })
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [diagram, viewport])
  const stopDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  return <DialogContent className="mermaid-viewer" showCloseButton={false} onClick={event => event.stopPropagation()}>
    <div className="mermaid-viewer-toolbar">
      <DialogTitle>{t('diagram.title')}</DialogTitle>
      <div className="ml-auto flex items-center gap-1">
        <Button variant="ghost" size="icon-sm" aria-label={t('diagram.zoomOut')} title={t('diagram.zoomOut')} onClick={() => zoom(1 / 1.25)}><HugeiconsIcon icon={MinusSignIcon} /></Button>
        <Button variant="ghost" size="sm" className="min-w-14 tabular-nums" aria-label={t('diagram.actualSize')} title={t('diagram.actualSize')} onClick={() => zoom(1, undefined, true)}>{Math.round(view.scale * 100)}%</Button>
        <Button variant="ghost" size="icon-sm" aria-label={t('diagram.zoomIn')} title={t('diagram.zoomIn')} onClick={() => zoom(1.25)}><HugeiconsIcon icon={Add01Icon} /></Button>
        <Button variant="ghost" size="icon-sm" aria-label={t('diagram.fit')} title={t('diagram.fit')} onClick={fit}><HugeiconsIcon icon={Maximize01Icon} /></Button>
        <DialogClose render={<Button variant="ghost" size="icon-sm" aria-label={t('diagram.close')} />}><HugeiconsIcon icon={Cancel01Icon} /></DialogClose>
      </div>
    </div>
    <div ref={setViewport} className="mermaid-viewer-viewport" data-dragging={dragging || undefined} tabIndex={0} role="region" aria-label={t('diagram.title')}
      onClick={event => event.preventDefault()}
      onKeyDown={event => {
        if (event.key === '+' || event.key === '=') zoom(1.25)
        else if (event.key === '-') zoom(1 / 1.25)
        else if (event.key === '0') fit()
        else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
          fitting.current = false
          setView(previous => ({ ...previous, x: previous.x + (event.key === 'ArrowLeft' ? 40 : event.key === 'ArrowRight' ? -40 : 0), y: previous.y + (event.key === 'ArrowUp' ? 40 : event.key === 'ArrowDown' ? -40 : 0) }))
        } else return
        event.preventDefault()
      }}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return
        event.preventDefault()
        event.currentTarget.focus()
        event.currentTarget.setPointerCapture(event.pointerId)
        fitting.current = false
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
        setDragging(true)
      }}
      onPointerMove={event => {
        const previous = drag.current
        if (!previous || previous.id !== event.pointerId) return
        const dx = event.clientX - previous.x, dy = event.clientY - previous.y
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
        setView(value => ({ ...value, x: value.x + dx, y: value.y + dy }))
      }}
      onPointerUp={stopDrag} onPointerCancel={stopDrag} onLostPointerCapture={stopDrag}>
      <div className="mermaid-viewer-diagram" style={{ width: diagram.width, height: diagram.height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }} dangerouslySetInnerHTML={{ __html: diagram.svg }} />
    </div>
    <DialogDescription className="mermaid-viewer-hint">{t('diagram.hint')}</DialogDescription>
  </DialogContent>
}
