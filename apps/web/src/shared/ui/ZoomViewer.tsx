/**
 * [INPUT]: 图片或图表原始尺寸、内容、标题与可选附加操作。
 * [OUTPUT]: 弹窗内缩放和平移，隔离查看器按键，避免操作后方画布。
 * [POS]: 图片附件、背景图片和 Mermaid 共用的缩放查看器，放在 Dialog 中使用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Add01Icon, MinusSignIcon, Maximize01Icon, Cancel01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { DialogClose, DialogContent, DialogDescription, DialogTitle } from '@monkeyai/ui/components/dialog'
import { fitDiagram, zoomDiagram, type DiagramTransform } from '../markdown/diagram-viewport'
import './zoom-viewer.css'

// 弹窗里的缩放查看器：Mermaid 图和图片附件共用。内容按原始尺寸摆放，滚轮缩放、拖动平移、键盘操作；
// 打开和窗口变化时先适应窗口，用户动过之后不再自动适应。放在 Dialog 里使用。

export function ZoomViewer({ title, width, height, hint, className, actions, children }: {
  title: string
  width: number
  height: number
  hint?: string
  className?: string
  /** 工具栏里缩放按钮之前的附加操作，如保存 */
  actions?: ReactNode
  children: ReactNode
}) {
  const { t } = useTranslation()
  const content = { width, height }
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const [view, setView] = useState<DiagramTransform>({ x: 0, y: 0, scale: 1 })
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  const fitting = useRef(true)
  const size = () => ({ width: viewport?.clientWidth ?? 0, height: viewport?.clientHeight ?? 0 })
  const fit = () => { fitting.current = true; setView(fitDiagram(content, size())) }
  const zoom = (factor: number, point?: { x: number; y: number }, absolute = false) => {
    fitting.current = false
    const bounds = size()
    // 很大的内容适应窗口时可能不到 1%；下限不能把它裁出视口
    const minimum = Math.min(0.1, fitDiagram(content, bounds).scale)
    setView(previous => zoomDiagram(previous, Math.min(8, Math.max(minimum, absolute ? factor : previous.scale * factor)), point ?? { x: bounds.width / 2, y: bounds.height / 2 }))
  }
  useEffect(() => {
    const element = viewport
    if (!element) return
    const resize = () => {
      if (fitting.current) setView(fitDiagram(content, { width: element.clientWidth, height: element.clientHeight }))
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    return () => observer.disconnect()
  }, [width, height, viewport])
  useEffect(() => {
    const element = viewport
    if (!element) return
    // React 委托的 wheel 监听是 passive 的；查看器自己接管这个手势
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1)
      zoom(Math.exp(-Math.max(-100, Math.min(100, delta)) * 0.01), { x: event.clientX - rect.left, y: event.clientY - rect.top })
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [width, height, viewport])
  const stopDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  return <DialogContent className={['zoom-viewer', className].filter(Boolean).join(' ')} showCloseButton={false} onClick={event => event.stopPropagation()}
    onKeyDown={event => {
      // 保留弹窗导航；其他按键不能落到后方画布的缩放、选工具或删除快捷键。
      if (event.key !== 'Tab' && event.key !== 'Escape') event.stopPropagation()
    }}>
    <div className="zoom-viewer-toolbar">
      <DialogTitle className="zoom-viewer-title">{title}</DialogTitle>
      <div className="ml-auto flex items-center gap-1">
        {actions}
        <Button variant="ghost" size="icon-sm" aria-label={t('diagram.zoomOut')} title={t('diagram.zoomOut')} onClick={() => zoom(1 / 1.25)}><HugeiconsIcon icon={MinusSignIcon} /></Button>
        <Button variant="ghost" size="sm" className="min-w-14 tabular-nums" aria-label={t('diagram.actualSize')} title={t('diagram.actualSize')} onClick={() => zoom(1, undefined, true)}>{Math.round(view.scale * 100)}%</Button>
        <Button variant="ghost" size="icon-sm" aria-label={t('diagram.zoomIn')} title={t('diagram.zoomIn')} onClick={() => zoom(1.25)}><HugeiconsIcon icon={Add01Icon} /></Button>
        <Button variant="ghost" size="icon-sm" aria-label={t('diagram.fit')} title={t('diagram.fit')} onClick={fit}><HugeiconsIcon icon={Maximize01Icon} /></Button>
        <DialogClose render={<Button variant="ghost" size="icon-sm" aria-label={t('diagram.close')} />}><HugeiconsIcon icon={Cancel01Icon} /></DialogClose>
      </div>
    </div>
    <div ref={setViewport} className="zoom-viewer-viewport" data-dragging={dragging || undefined} tabIndex={0} role="region" aria-label={title}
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
      <div className="zoom-viewer-content" style={{ width, height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>{children}</div>
    </div>
    <DialogDescription className="zoom-viewer-hint">{hint ?? t('diagram.hint')}</DialogDescription>
  </DialogContent>
}
