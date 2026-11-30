/**
 * [INPUT]: 接收当前界面语言、固定底图、可选已有批注及显式保存回调。
 * [OUTPUT]: 可信截图编辑层，支持元素选区、拖拽区域、稳定编号、多行输入与编辑删除，最后一条删除同步移除附件；改文字保留目标快照，重画区域清除元素信息。
 * [POS]: 固定附件编辑层；网页就地输入由独立原生浮层承载，保存只交付聊天草稿。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { errorMessage } from '@/shared/errors'
import { useTranslation } from 'react-i18next'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { BROWSER_ANNOTATION_LIMITS as LIMITS, isBrowserAnnotation, type BrowserAnnotation, type BrowserAnnotationItem, type BrowserAnnotationRect } from '@monkeyai/protocol'
import type { BrowserAnnotationCapture } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { renderBrowserAnnotation, annotationError } from './browser-annotation'
import './browser-annotation.css'

export function BrowserAnnotationEditor({ capture, initial, selectedId, region = false, onCommit, onClose, onRemove }: {
  capture: BrowserAnnotationCapture
  initial?: BrowserAnnotation
  selectedId?: string
  region?: boolean
  onCommit(annotation: BrowserAnnotation, image: string): Promise<void>
  onClose(): void
  onRemove?(): void
}) {
  const { t, i18n } = useTranslation()
  const number = (value: number) => value.toLocaleString(i18n.language)
  const [items] = useState(initial?.items ?? [])
  const selected = initial?.items.find(item => item.id === selectedId)
  const [rect, setRect] = useState<BrowserAnnotationRect | null>(selected?.rect ?? (region ? null : capture.rect))
  const [text, setText] = useState(selected?.text ?? '')
  const [editing, setEditing] = useState<string | null>(selected?.id ?? null)
  const [selection, setSelection] = useState<Pick<BrowserAnnotationItem, 'point' | 'target'>>(() => selected ? { point: selected.point, target: selected.target } : region ? { target: { kind: 'region' } } : { point: capture.point, target: capture.target })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [size, setSize] = useState({ width: 0, height: 0 })
  const container = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const nextNumber = useRef(Math.max(0, ...items.map(item => item.number)) + 1)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    const element = container.current
    if (!element) return
    const measure = () => {
      const bounds = element.getBoundingClientRect()
      const scale = Math.min(bounds.width / capture.width, bounds.height / capture.height)
      setSize({ width: capture.width * scale, height: capture.height * scale })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element); measure()
    return () => observer.disconnect()
  }, [capture.width, capture.height])
  useEffect(() => { if (rect) input.current?.focus() }, [rect !== null])
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) { event.preventDefault(); event.stopPropagation(); onClose() }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [busy, onClose])
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    return { x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)), y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) }
  }
  const persist = async (next: BrowserAnnotationItem[]) => {
    if (busy || !next.length) return
    const annotation: BrowserAnnotation = { version: 1, id: capture.id, url: capture.url, title: capture.title, capturedAt: capture.capturedAt, width: capture.width, height: capture.height, baseUri: capture.baseUri, items: next }
    if (!isBrowserAnnotation(annotation)) { setError('annotation_limit_exceeded'); return }
    setBusy(true); setError('')
    try { await onCommit(annotation, await renderBrowserAnnotation(capture.dataUrl, annotation)) }
    catch (error) { if (mounted.current) setError(errorMessage(error)) }
    finally { if (mounted.current) setBusy(false) }
  }
  const save = () => {
    if (!rect || !text.trim() || busy) return
    const existing = items.find(item => item.id === editing)
    const item = { id: existing?.id ?? crypto.randomUUID(), number: existing?.number ?? nextNumber.current, rect, text: text.trim(), ...selection }
    void persist(existing ? items.map(value => value.id === editing ? item : value) : [...items, item])
  }
  const select = (item: BrowserAnnotationItem) => { setEditing(item.id); setRect(item.rect); setSelection({ point: item.point, target: item.target }); setText(item.text); setError(''); input.current?.focus() }
  const popupWidth = Math.min(320, Math.max(200, size.width - 24))
  const left = rect ? Math.max(12, Math.min(size.width - popupWidth - 12, rect.x * size.width)) : 12
  const preferredTop = rect ? (rect.y + rect.height) * size.height + 12 : 12
  const top = Math.max(12, Math.min(Math.max(12, size.height - 234), preferredTop))
  return <div ref={container} className="browser-annotation-editor">
    <div className="browser-annotation-image" style={{ width: size.width, height: size.height }}
      onPointerDown={event => {
        if (busy || (event.target as HTMLElement).closest('button, textarea, .browser-annotation-popover')) return
        const start = point(event)
        drag.current = start; event.currentTarget.setPointerCapture(event.pointerId)
        setEditing(null); setSelection({ target: { kind: 'region' } }); setRect({ ...start, width: 0.001, height: 0.001 })
      }}
      onPointerMove={event => {
        if (!drag.current) return
        const p = point(event), start = drag.current
        setRect({ x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), width: Math.max(0.001, Math.abs(p.x - start.x)), height: Math.max(0.001, Math.abs(p.y - start.y)) })
      }}
      onPointerUp={event => {
        if (!drag.current) return
        const p = point(event), start = drag.current
        drag.current = null
        if (Math.abs(p.x - start.x) * size.width < 4 && Math.abs(p.y - start.y) * size.height < 4) setRect({ x: Math.max(0, p.x - 0.015), y: Math.max(0, p.y - 0.015), width: Math.min(0.03, 1 - Math.max(0, p.x - 0.015)), height: Math.min(0.03, 1 - Math.max(0, p.y - 0.015)) })
        input.current?.focus()
      }} onPointerCancel={() => { drag.current = null }}>
      <img src={capture.dataUrl} alt={t('webAnnotation.frozenAlt')} draggable={false} />
      {items.map(item => <button key={item.id} type="button" className="browser-annotation-mark" style={rectStyle(item.rect)} aria-label={t('webAnnotation.editItem', { number: item.number })} disabled={busy} onClick={() => select(item)}><span>{item.number}</span></button>)}
      {rect && <div className="browser-annotation-selection" style={rectStyle(rect)} />}
      {rect && <div className="browser-annotation-popover" role="dialog" aria-label={editing ? t('webAnnotation.editDialog') : t('webAnnotation.addDialog')} style={{ left, top, width: popupWidth }}>
        <header><strong><span className="browser-annotation-number">{items.find(item => item.id === editing)?.number ?? nextNumber.current}</span> {editing ? t('webAnnotation.editTitle') : t('webAnnotation.addTitle')}</strong><button type="button" aria-label={t('webAnnotation.closeEditor')} disabled={busy} onClick={onClose}>×</button></header>
        <textarea dir="auto" ref={input} value={text} rows={3} placeholder={t('webAnnotation.placeholder')} aria-label={t('webAnnotation.text')} disabled={busy}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            event.stopPropagation()
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) { event.preventDefault(); save() }
          }} />
        {error && <p className="browser-annotation-error" role="alert">{annotationError(error, t)}</p>}
        <footer><small>{number(Array.from(text).length)}/{number(LIMITS.text)}</small>
          {editing && (items.length > 1 || onRemove) && <Button type="button" size="sm" variant="ghost" className="browser-annotation-remove" disabled={busy} onClick={() => { if (items.length === 1) onRemove?.(); else void persist(items.filter(item => item.id !== editing)) }}>{t('webAnnotation.delete')}</Button>}
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onClose}>{t('webAnnotation.cancel')}</Button>
          <Button type="button" size="sm" disabled={busy || !text.trim() || Array.from(text).length > LIMITS.text} onClick={save}>{busy ? t('webAnnotation.saving') : editing ? t('webAnnotation.saveChanges') : t('webAnnotation.addToChat')}</Button></footer>
        <small className="browser-annotation-key-hint">{t('webAnnotation.keyboard')}</small>
      </div>}
    </div>
    <div className="browser-annotation-caption"><span>{rect ? t('webAnnotation.reselect') : t('webAnnotation.selectRegion')}</span><Button type="button" size="sm" variant="outline" disabled={busy} onClick={onClose}>{initial ? t('webAnnotation.backToPreview') : t('webAnnotation.backToPage')}</Button></div>
  </div>
}
function rectStyle(rect: BrowserAnnotationRect) { return { left: rect.x * 100 + '%', top: rect.y * 100 + '%', width: rect.width * 100 + '%', height: rect.height * 100 + '%' } }
