/**
 * [INPUT]: 接收固定标记图的来源、批注元数据与可选草稿修改回调。
 * [OUTPUT]: 复用统一附件条，以逐条修改删除和简短目标标签展示详情；修改关闭预览后交回原网页，不提供重复操作栏。
 * [POS]: 输入框、队列和历史共用的截图批注附件卡片。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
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
      else setError('截图暂不可用，点击重试')
    }).catch(error => { if (current) setError(annotationError(error)) })
    return () => { current = false; alive.current = false; editRequest.current++ }
  }, [key])
  const edit = async (item: BrowserAnnotationItem) => {
    if (!canEdit || !onEdit || loading) return
    const request = ++editRequest.current
    setLoading(true); setError('')
    try {
      const target = await host.browser.annotate?.(scope!, { type: 'locate', id: annotation.id, itemId: item.id })
      if (!target) throw new Error('原网页已关闭或内容已变化，无法定位这条批注')
      if (!alive.current || request !== editRequest.current) return
      onEdit(target, annotation.id, item.id)
      setOpen(false)
    } catch (error) { if (alive.current && request === editRequest.current) setError(annotationError(error)) }
    finally { if (alive.current && request === editRequest.current) setLoading(false) }
  }
  const remove = async (item: BrowserAnnotationItem) => {
    if (!canEdit || loading) return
    if (annotation.items.length === 1) { onRemove?.(); setOpen(false); return }
    setLoading(true); setError('')
    try {
      const base = await loadImagePreview({ kind: 'host', uri: annotation.baseUri! })
      if (base.kind !== 'image') throw new Error('原始底图暂不可用，未删除批注')
      const value = { ...annotation, items: annotation.items.filter(value => value.id !== item.id) }
      const file = await host.browser.saveAnnotation!(scope!, value, await renderBrowserAnnotation(base.url, value))
      if (!alive.current || !onChange?.(file)) throw new Error('聊天草稿发生了变化，未覆盖新输入')
    } catch (error) { if (alive.current) setError(annotationError(error)) }
    finally { if (alive.current) setLoading(false) }
  }
  const retry = async () => {
    setLoading(true)
    try {
      const result = await loadImagePreview(source, true)
      if (alive.current && result.kind === 'image') { setImage(result.url); setError('') }
    } catch (error) { if (alive.current) setError(annotationError(error)) }
    finally { if (alive.current) setLoading(false) }
  }
  return <>
    <button type="button" className="attachment-card-content browser-annotation-chip" aria-label={'查看截图和 ' + annotation.items.length + ' 条批注'} onClick={() => { setOpen(true); if (!image) void retry() }}>
      <span className="attachment-card-preview">{image ? <img src={image} alt="带编号标记的网页截图" draggable={false} /> : <FileTypeIcon path="网页批注.png" size={16} variant="attachment" />}</span>
      <span className="attachment-card-title">网页批注 · {annotation.items.length} 条</span>
    </button>
    <Dialog open={open} onOpenChange={value => { setOpen(value); if (!value) { editRequest.current++; setLoading(false) } }}>
      <DialogContent className="browser-annotation-dialog" style={{ '--browser-annotation-ratio': annotation.width / annotation.height } as CSSProperties} closeLabel="关闭预览">
        <DialogHeader className="browser-annotation-dialog-header">
          <DialogTitle className="browser-annotation-page-title">{annotation.title || '截图批注'}</DialogTitle>
          <DialogDescription className="sr-only">{annotation.items.length} 条批注，编号与截图中的标记对应。</DialogDescription>
        </DialogHeader>
          <div className="browser-annotation-preview">
            <div className="browser-annotation-preview-image">{image ? <div className="browser-annotation-preview-frame">
              <img src={image} alt="带编号标记的网页截图" />
              {canEdit && onEdit && annotation.items.map(item => <button key={item.id} type="button" className="browser-annotation-preview-marker browser-annotation-number" style={markerStyle(annotation, item)} aria-label={'编辑截图标记 ' + item.number} disabled={loading} onClick={() => void edit(item)}>{item.number}</button>)}
            </div> : <Button type="button" variant="outline" disabled={loading} onClick={() => void retry()}>重试加载截图</Button>}</div>
            <ol className="browser-annotation-comments" aria-label="批注列表">{annotation.items.map(item => <li key={item.id}>
              <span className="browser-annotation-number" aria-label={'批注 ' + item.number}>{item.number}</span>
              <div className="browser-annotation-comment-body">
                {item.target && <div className="browser-annotation-target">
                  <span className="browser-annotation-target-kind">{item.target.kind === 'region' ? '区域' : item.target.role || item.target.tag}</span>
                  {item.target.kind === 'element' && item.target.name && <span className="browser-annotation-target-name" title={item.target.name}>{item.target.name}</span>}
                </div>}
                <p className="browser-annotation-comment-text select-text">{item.text}</p>
              </div>
              {canEdit && <div className="browser-annotation-comment-actions">
                {onEdit && <Button type="button" size="sm" variant="ghost" aria-label={'修改批注 ' + item.number} disabled={loading} onClick={() => void edit(item)}>修改</Button>}
                {(annotation.items.length > 1 || onRemove) && <Button type="button" size="sm" variant="ghost" className="browser-annotation-remove" aria-label={'删除批注 ' + item.number} disabled={loading} onClick={() => void remove(item)}>删除</Button>}
              </div>}
            </li>)}</ol>
          </div>
        {error && <p role="alert" className="browser-annotation-error">{error}</p>}
      </DialogContent>
    </Dialog>
  </>
}
function markerStyle(annotation: BrowserAnnotation, item: BrowserAnnotationItem): CSSProperties {
  const radius = 12 * Math.max(1, Math.min(annotation.width / 1200, annotation.height / 800))
  const x = item.point?.x ?? item.rect.x, y = item.point?.y ?? item.rect.y
  return { left: Math.max(radius, Math.min(annotation.width - radius, x * annotation.width)) / annotation.width * 100 + '%', top: Math.max(radius, Math.min(annotation.height - radius, y * annotation.height)) / annotation.height * 100 + '%' }
}
