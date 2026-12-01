/**
 * [INPUT]: 依赖文档格式、账号原件读取、桌面 Office 视口、系统保存对话框及详情页的路径栏。
 * [OUTPUT]: 提供文件封面和路径栏操作。按选择读取或保存原件，受控模式由 HTML 或 SVG 阅读器展开正文。专注切换保留视口。有原件却缺少地址时提示不可用。
 * [POS]: 知识库阅读页的原件操作；服务端地址和账号凭证不进入预览器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { KnowledgeDocument } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { HugeiconsIcon } from '@hugeicons/react'
import { Download04Icon, ViewIcon, ViewOffSlashIcon } from '@hugeicons/core-free-icons'
import { KnowledgeFileMark } from './KnowledgeFileMark'
import { KnowledgeReadingFocus } from './KnowledgeFocusButton'
import './knowledge-files.css'
import { host } from '@/services/host'
import type { KnowledgeClient } from '@/services/knowledge-bases'
import { knowledgeDocumentFormat, knowledgeOriginalName } from '@/features/settings/knowledge-document-format'
import { formatBytes } from '@/shared/bytes'
import { errorMessage, isMissingAccountMethod } from '@/shared/errors'
import { OfficePreviewViewport } from '@/features/workspace/OfficePreviewViewport'
import '@/features/workspace/office-preview.css'

type Preview = { kind: 'office' | 'image' | 'pdf'; url: string }
function release(preview: Preview | null) {
  if (preview?.kind === 'office') void host.officePreview.revoke(preview.url).catch(() => {})
  else if (preview) URL.revokeObjectURL(preview.url)
}

export function KnowledgeOriginal({ client, doc, status, toolbar, readingControls, readingPreview }: {
  client: KnowledgeClient; doc: KnowledgeDocument; status?: ReactNode; toolbar?: HTMLElement | null; readingControls?: ReactNode; readingPreview?: { expanded: boolean; toggle(): void }
}) {
  const { t, i18n } = useTranslation()
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [size, setSize] = useState<number>()
  const [error, setError] = useState<unknown>()
  const current = useRef<Preview | null>(null)
  const previewButton = useRef<HTMLButtonElement>(null), restoreFocus = useRef(false)
  const alive = useRef(true), running = useRef(false)
  useLayoutEffect(() => {
    if (busy || !restoreFocus.current) return
    if (document.activeElement === document.body) previewButton.current?.focus({ preventScroll: true })
    restoreFocus.current = false
  }, [preview, busy, readingPreview?.expanded])
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; release(current.current); current.current = null }
  }, [])
  const format = doc.file_type ?? (readingControls ? knowledgeDocumentFormat(doc) : undefined) ?? ''
  const image = format === 'png' || format === 'jpg'
  const native = host.kind === 'electron' && host.features?.officePreview !== false && Boolean(host.officePreview?.createOriginal) && ['docx', 'xlsx', 'pptx', 'pdf'].includes(format)
  const pdf = host.kind !== 'electron' && format === 'pdf' && navigator.pdfViewerEnabled
  const inline = status === undefined
  const expanded = readingPreview?.expanded ?? Boolean(preview || readingControls)
  const dock = expanded && !inline ? toolbar : null
  const sizeLabel = size !== undefined ? formatBytes(size, i18n.language) : undefined
  const downloadLabel = t('settings.knowledgeBases.downloadOriginal')
  const previewLabel = t(expanded ? 'settings.knowledgeBases.closePreview' : 'settings.knowledgeBases.editor.preview')
  async function open(download: boolean) {
    if (running.current || !doc.url || !doc.has_original) return
    running.current = true; setBusy(true); setError(undefined)
    try {
      const bytes = await client.original(doc.kb_id, doc.id, doc.url)
      if (!alive.current) return
      setSize(bytes.byteLength)
      if (download) {
        const name = knowledgeOriginalName(doc)
        if (host.kind === 'electron') await host.saveFile(bytes, name)
        else {
          const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
          const link = document.createElement('a')
          link.href = url; link.download = name; link.click()
          window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
        }
        return
      }
      const next: Preview = native
        ? { kind: 'office', url: (await host.officePreview.createOriginal!(client.scope, format, bytes)).url }
        : { kind: image ? 'image' : 'pdf', url: URL.createObjectURL(new Blob([bytes], { type: pdf ? 'application/pdf' : format === 'png' ? 'image/png' : 'image/jpeg' })) }
      if (!alive.current) { release(next); return }
      current.current = next; setPreview(next)
    } catch (cause) { if (alive.current) setError(cause) }
    finally { running.current = false; if (alive.current) setBusy(false) }
  }
  const actions = <div className="knowledge-original-actions">
    {(readingPreview || (doc.url && doc.has_original && (native || image || pdf))) && <Button ref={previewButton} size="sm" variant={dock ? 'ghost' : expanded ? 'outline' : 'default'}
      disabled={busy} aria-expanded={expanded} aria-label={previewLabel} title={dock ? previewLabel : undefined} onClick={() => {
        restoreFocus.current = previewButton.current?.matches(':focus-visible') ?? false
        if (readingPreview) readingPreview.toggle()
        else if (preview) { release(current.current); current.current = null; setPreview(null) }
        else void open(false)
      }}><HugeiconsIcon icon={expanded ? ViewOffSlashIcon : ViewIcon} size={16} aria-hidden="true" /><span>{previewLabel}</span></Button>}
    {readingControls}
    {dock && <KnowledgeReadingFocus />}
    {doc.url && doc.has_original ? <Button size={dock ? 'icon-sm' : 'sm'} variant={dock || preview ? 'ghost' : 'outline'} disabled={busy} aria-label={downloadLabel}
      title={dock ? [downloadLabel, sizeLabel].filter(Boolean).join(' · ') : undefined} onClick={() => void open(true)}>
      <HugeiconsIcon icon={Download04Icon} size={16} aria-hidden="true" />{!dock && downloadLabel}
    </Button> : (doc.has_original || !readingControls) && <span>{t('settings.knowledgeBases.originalUnavailable')}</span>}
  </div>
  return <section className="knowledge-original" aria-label={doc.title} data-expanded={expanded || undefined} data-inline={inline || undefined} aria-busy={busy}>
    <header className="knowledge-original-cover">
      {!expanded && !inline && <div className="knowledge-original-art" aria-hidden="true">
        <div className="knowledge-paper-stack"><KnowledgeFileMark format={format} /></div>
      </div>}
      {dock ? createPortal(<div className="knowledge-preview-tools">
        <div className="knowledge-preview-facts">{status}{sizeLabel && <span>{sizeLabel}</span>}</div>
        {actions}
      </div>, dock) : <div className="knowledge-original-bar">
        <div className="knowledge-original-identity">
          {(preview || inline) && <KnowledgeFileMark format={format} />}
          <div className="knowledge-original-caption">
            {!inline && <h2 dir="auto" title={doc.title}>{doc.title}</h2>}
            <div className="knowledge-original-meta">
              {inline ? <span>{t('settings.knowledgeBases.originalFile')}</span> : <span>{format.toUpperCase()}</span>}
              {status}{sizeLabel && <span>{sizeLabel}</span>}
            </div>
          </div>
        </div>
        {actions}
      </div>}
      {busy && <p role="status">{t('settings.common.loading')}</p>}
      {doc.has_original && doc.url && !image && !native && !pdf && ['pdf', 'docx', 'xlsx', 'pptx', 'xls'].includes(format) &&
        <p>{t('settings.knowledgeBases.noOriginalPreview')}</p>}
      {Boolean(error) && <p role="alert">{isMissingAccountMethod(error) ? t('settings.knowledgeBases.fileClientUnavailable') : errorMessage(error)}</p>}
    </header>
    {preview && <div className="knowledge-original-stage">
      {preview.kind === 'office' ? <OfficePreviewViewport url={preview.url} /> :
        preview.kind === 'image' ? <img src={preview.url} alt={doc.title} /> : <iframe title={doc.title} src={preview.url} />}
    </div>}
  </section>
}
