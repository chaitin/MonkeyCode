/**
 * [INPUT]: 接收当前界面语言、固定标记图的来源、批注元数据与可选草稿修改回调。
 * [OUTPUT]: 复用统一附件条，以逐条修改删除和简短目标标签展示详情；修改关闭预览后交回原网页，不提供重复操作栏。
 * [POS]: 输入框、队列和历史共用的截图批注附件卡片。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { errorMessage } from '@/shared/errors'
import { useTranslation } from 'react-i18next'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { BrowserAnnotation, BrowserAnnotationItem } from '@monkeyai/protocol'
import type { BrowserTarget, FileAttachment, WorkspaceScope } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@monkeyai/ui/components/dialog'
import { host } from '@/services/host'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import { loadImagePreview, imageSourceKey, type ImageSource } from './preview'
import { annotationError, renderBrowserAnnotation } from './browser-annotation'
import './browser-annotation.css'

export function BrowserAnnotationAttachment({ source, annotation, scope, onChange, onRemove, onEdit }: {
  source: ImageSource
  annotation: BrowserAnnotation
  scope?: WorkspaceScope
  onEdit?(target: BrowserTarget, id: string, itemId: string): void
  onChange?(file: FileAttachment): boolean
  onRemove?(): void
}) {
  const { t, i18n } = useTranslation()
  const number = (value: number) => value.toLocaleString(i18n.language)
  const [image, setImage] = useState<string>()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const alive = useRef(true)
  const key = imageSourceKey(source)
  const canEdit = Boolean(onChange && scope && annotation.baseUri && host.browser.saveAnnotation)
  const editRequest = useRef(0)
  useEffect(() => {
    alive.current = true; let current = true
    setImage(undefined); setError('')
    void loadImagePreview(source).then(result => {
      if (!current) return
      if (result.kind === 'image') setImage(result.url)
      else setError('annotation_missing_screenshot')
    }).catch(error => { if (current) setError(errorMessage(error)) })
    return () => { current = false; alive.current = false; editRequest.current++ }
  }, [key])
  const edit = async (item: BrowserAnnotationItem) => {
    if (!canEdit || !onEdit || loading) return
    const request = ++editRequest.current
    setLoading(true); setError('')
    try {
      const target = await host.browser.annotate?.(scope!, { type: 'locate', id: annotation.id, itemId: item.id })
      if (!target) throw new Error('annotation_target_gone')
      if (!alive.current || request !== editRequest.current) return
      onEdit(target, annotation.id, item.id)
      setOpen(false)
    } catch (error) { if (alive.current && request === editRequest.current) setError(errorMessage(error)) }
    finally { if (alive.current && request === editRequest.current) setLoading(false) }
  }
  const remove = async (item: BrowserAnnotationItem) => {
    if (!canEdit || loading) return
    if (annotation.items.length === 1) { onRemove?.(); setOpen(false); return }
    setLoading(true); setError('')
    try {
      const base = await loadImagePreview({ kind: 'host', uri: annotation.baseUri! })
      if (base.kind !== 'image') throw new Error('annotation_base_missing')
      const value = { ...annotation, items: annotation.items.filter(value => value.id !== item.id) }
      const file = await host.browser.saveAnnotation!(scope!, value, await renderBrowserAnnotation(base.url, value))
      if (!alive.current || !onChange?.(file)) throw new Error('annotation_draft_changed')
    } catch (error) { if (alive.current) setError(errorMessage(error)) }
    finally { if (alive.current) setLoading(false) }
  }
  const retry = async () => {
    setLoading(true)
    try {
      const result = await loadImagePreview(source, true)
      if (alive.current && result.kind === 'image') { setImage(result.url); setError('') }
    } catch (error) { if (alive.current) setError(errorMessage(error)) }
    finally { if (alive.current) setLoading(false) }
  }
  return <>
    <button type="button" className="attachment-card-content browser-annotation-chip" aria-label={t('webAnnotation.preview', { total: number(annotation.items.length) })} onClick={() => { setOpen(true); if (!image) void retry() }}>
      <span className="attachment-card-preview">{image ? <img src={image} alt={t('webAnnotation.screenshotAlt')} draggable={false} /> : <FileTypeIcon path="annotation.png" size={16} variant="attachment" />}</span>
      <span className="attachment-card-title">{t('webAnnotation.chip', { total: number(annotation.items.length) })}</span>
    </button>
    <Dialog open={open} onOpenChange={value => { setOpen(value); if (!value) { editRequest.current++; setLoading(false) } }}>
      <DialogContent className="browser-annotation-dialog" style={{ '--browser-annotation-ratio': annotation.width / annotation.height } as CSSProperties} closeLabel={t('webAnnotation.closePreview')}>
        <DialogHeader className="browser-annotation-dialog-header">
          <DialogTitle className="browser-annotation-page-title">{annotation.title || t('webAnnotation.fallbackTitle')}</DialogTitle>
          <DialogDescription className="sr-only">{t('webAnnotation.description', { total: number(annotation.items.length) })}</DialogDescription>
        </DialogHeader>
          <div className="browser-annotation-preview">
            <div className="browser-annotation-preview-image">{image ? <div className="browser-annotation-preview-frame">
              <img src={image} alt={t('webAnnotation.screenshotAlt')} />
              {canEdit && onEdit && annotation.items.map(item => <button key={item.id} type="button" className="browser-annotation-preview-marker browser-annotation-number" style={markerStyle(annotation, item)} aria-label={t('webAnnotation.editMarker', { number: item.number })} disabled={loading} onClick={() => void edit(item)}>{item.number}</button>)}
            </div> : <Button type="button" variant="outline" disabled={loading} onClick={() => void retry()}>{t('webAnnotation.retryScreenshot')}</Button>}</div>
            <ol className="browser-annotation-comments" aria-label={t('webAnnotation.list')}>{annotation.items.map(item => <li key={item.id}>
              <span className="browser-annotation-number" aria-label={t('webAnnotation.item', { number: item.number })}>{item.number}</span>
              <div className="browser-annotation-comment-body">
                {item.target && <div className="browser-annotation-target">
                  <span className="browser-annotation-target-kind">{item.target.kind === 'region' ? t('webAnnotation.region') : item.target.role || item.target.tag}</span>
                  {item.target.kind === 'element' && item.target.name && <span className="browser-annotation-target-name" title={item.target.name}>{item.target.name}</span>}
                </div>}
                <p dir="auto" className="browser-annotation-comment-text select-text">{item.text}</p>
              </div>
              {canEdit && <div className="browser-annotation-comment-actions">
                {onEdit && <Button type="button" size="sm" variant="ghost" aria-label={t('webAnnotation.editItem', { number: item.number })} disabled={loading} onClick={() => void edit(item)}>{t('webAnnotation.edit')}</Button>}
                {(annotation.items.length > 1 || onRemove) && <Button type="button" size="sm" variant="ghost" className="browser-annotation-remove" aria-label={t('webAnnotation.deleteItem', { number: item.number })} disabled={loading} onClick={() => void remove(item)}>{t('webAnnotation.delete')}</Button>}
              </div>}
            </li>)}</ol>
          </div>
        {error && <p role="alert" className="browser-annotation-error">{annotationError(error, t)}</p>}
      </DialogContent>
    </Dialog>
  </>
}
function markerStyle(annotation: BrowserAnnotation, item: BrowserAnnotationItem): CSSProperties {
  const radius = 12 * Math.max(1, Math.min(annotation.width / 1200, annotation.height / 800))
  const x = item.point?.x ?? item.rect.x, y = item.point?.y ?? item.rect.y
  return { left: Math.max(radius, Math.min(annotation.width - radius, x * annotation.width)) / annotation.width * 100 + '%', top: Math.max(radius, Math.min(annotation.height - radius, y * annotation.height)) / annotation.height * 100 + '%' }
}
