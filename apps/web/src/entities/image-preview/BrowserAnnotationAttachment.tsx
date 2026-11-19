/**
 * [INPUT]: 接收固定标记图的来源、批注元数据与可选草稿修改回调。
 * [OUTPUT]: 复用统一附件条的图标/缩略图和单行数量标题，以简短目标标签展示批注，保留固定截图与全文预览及草稿编辑，不提供截图下载，只读预览不留空操作栏。
 * [POS]: 输入框、队列和历史共用的截图批注附件卡片。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import type { BrowserAnnotation, BrowserAnnotationItem } from '@monkeyai/protocol'
import type { BrowserAnnotationCapture, FileAttachment, WorkspaceScope } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@monkeyai/ui/components/dialog'
import { host } from '@/services/host'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import { loadImagePreview, imageSourceKey, type ImageSource } from './preview'
import { annotationError } from './browser-annotation'
import { BrowserAnnotationEditor } from './BrowserAnnotationEditor'
import './browser-annotation.css'

export function BrowserAnnotationAttachment({ source, annotation, scope, onChange, onRemove }: {
  source: ImageSource
  annotation: BrowserAnnotation
  scope?: WorkspaceScope
  onChange?(file: FileAttachment): boolean
  onRemove?(): void
}) {
  const [image, setImage] = useState<string>()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<BrowserAnnotationCapture | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const alive = useRef(true)
  const key = imageSourceKey(source)
  useEffect(() => {
    alive.current = true; let current = true
    setImage(undefined); setError('')
    void loadImagePreview(source).then(result => {
      if (!current) return
      if (result.kind === 'image') setImage(result.url)
      else setError('截图暂不可用，点击重试')
    }).catch(error => { if (current) setError(annotationError(error)) })
    return () => { current = false; alive.current = false }
  }, [key])
  const edit = async (item?: BrowserAnnotationItem) => {
    if (!annotation.baseUri || !onChange || !scope || !host.browser.saveAnnotation) return
    setLoading(true); setError('')
    try {
      const base = await loadImagePreview({ kind: 'host', uri: annotation.baseUri })
      if (base.kind !== 'image') throw new Error('原始底图暂不可用，现有截图和批注仍可查看')
      if (alive.current) setEditing({ id: annotation.id, dataUrl: base.url, baseUri: annotation.baseUri, width: annotation.width, height: annotation.height, url: annotation.url, title: annotation.title, capturedAt: annotation.capturedAt, rect: item?.rect ?? annotation.items[0].rect, point: (item ?? annotation.items[0]).point, target: (item ?? annotation.items[0]).target })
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
    <Dialog open={open} onOpenChange={value => { setOpen(value); if (!value) setEditing(null) }}>
      <DialogContent className="sm:max-w-4xl" closeLabel="关闭预览">
        <DialogHeader><DialogTitle>网页截图批注</DialogTitle><DialogDescription>{annotation.title || '网页截图'} · {annotation.items.length} 条批注</DialogDescription></DialogHeader>
        {editing ? <div className="browser-annotation-dialog-editor">
          <BrowserAnnotationEditor capture={editing} initial={annotation} selectedId={annotation.items[0]?.id} onClose={() => setEditing(null)}
            onCommit={async (value, image) => {
              const file = await host.browser.saveAnnotation!(scope!, value, image)
              if (!alive.current || !onChange?.(file)) throw new Error('聊天草稿发生了变化，未覆盖新输入')
              setEditing(null)
            }} />
        </div> : <>
          <div className="browser-annotation-preview">
            <div className="browser-annotation-preview-image">{image ? <img src={image} alt="实际发送给 AI 的固定截图" /> : <Button type="button" variant="outline" disabled={loading} onClick={() => void retry()}>重试加载截图</Button>}</div>
            <ol className="browser-annotation-comments">{annotation.items.map(item => <li key={item.id}>
              <span className="browser-annotation-number">{item.number}</span>
              <div className="browser-annotation-comment-body">
                {item.target && <div className="browser-annotation-target">
                  <span className="browser-annotation-target-kind">{item.target.kind === 'region' ? '区域' : item.target.role || item.target.tag}</span>
                  {item.target.kind === 'element' && item.target.name && <span className="browser-annotation-target-name" title={item.target.name}>{item.target.name}</span>}
                </div>
                <p className="browser-annotation-comment-text select-text">{item.text}</p>
              </div>
            </li>)}</ol>
          </div>
          {(onRemove || (onChange && scope && annotation.baseUri)) && <div className="browser-annotation-preview-controls">
            {onRemove && <Button type="button" variant="ghost" onClick={() => { onRemove(); setOpen(false) }}>删除附件</Button>}
            {onChange && scope && annotation.baseUri && <Button type="button" variant="outline" disabled={loading} onClick={() => void edit()}>编辑批注</Button>}
          </div>}
          <p className="text-xs text-muted-foreground">最终发送此截图与批注文字，不会重新截图。请检查画面中是否包含敏感信息。</p>
        </>}
        {error && <p role="alert" className="browser-annotation-error">{error}</p>}
      </DialogContent>
    </Dialog>
  </>
}
