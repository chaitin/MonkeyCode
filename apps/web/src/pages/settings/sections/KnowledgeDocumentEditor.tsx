/**
 * [INPUT]: 依赖账号正文读写及图片读取、版本与权限快照、共享 Markdown 编辑器、专注模式按钮、提交校验与目录导航。
 * [OUTPUT]: 提供原地新建与编辑、专注模式、视图与导入菜单、保存及草稿离开确认。按服务端格式编辑 Markdown 或源码，详情只读时禁止提交，长 Markdown 默认打开源码。
 * [POS]: 文件读入草稿时保留文档来源。按窗口语言显示导入失败原因、正文用量和入队回执，保存失败保留草稿及读取版本。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Upload01Icon, MoreHorizontalIcon, CodeIcon, ViewIcon, TextFontIcon } from '@hugeicons/core-free-icons'
import { KnowledgeFocusButton } from './KnowledgeFocusButton'
import { toast } from 'sonner'
import { KNOWLEDGE_DOCUMENT_MAX_BYTES, type KnowledgeDocumentInput } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@monkeyai/ui/components/alert-dialog'
import { useFormValidation } from '@/shared/ui/useFormValidation'
import { MarkdownEditor, type MarkdownEditorMode } from '@/shared/markdown/MarkdownEditor'
import { KnowledgeFileError, readKnowledgeFile, type KnowledgeClient } from '@/services/knowledge-bases'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { knowledgeWriteError } from '@/features/settings/knowledge-permissions'
import { AUTO_KNOWLEDGE_PREVIEW_LENGTH, canEditKnowledgeDocument, isPlainKnowledgeDocument } from '@/features/settings/knowledge-document-format'
import { useKnowledgeImages } from '@/features/settings/KnowledgeDocumentImage'
import { KnowledgeError, KnowledgeLoading } from './KnowledgeBaseListControls'
import './knowledge-document-editor.css'

export interface KnowledgeDocumentEditorHandle {
  requestLeave(proceed: () => void, cancel?: () => void): boolean
}

export function KnowledgeDocumentEditor({ ref, client, id, documentId, parentId, onClose, onSaved, versioned = false, writeAllowed: scopeWritable = true, onFailure, navigation, focused = false, onFocusChange, onProtectedChange }: {
  ref?: Ref<KnowledgeDocumentEditorHandle>; client: KnowledgeClient; id: string; documentId?: string; parentId?: string | null
  onClose(): void; onSaved(id: string): void; versioned?: boolean; writeAllowed?: boolean; onFailure?(): void
  navigation?: ReactNode; focused?: boolean; onFocusChange?(): void; onProtectedChange?(value: boolean): void
}) {
  const { t, i18n } = useTranslation()
  const load = useCallback(() => documentId ? client.document(id, documentId) : Promise.resolve(null), [client, id, documentId])
  const state = useKnowledgeQuery(load)
  const images = useKnowledgeImages(client, id)
  const [draft, setDraft] = useState<KnowledgeDocumentInput>({ title: '', content: '', source_type: 'text', mime_type: 'text/markdown' })
  const original = useRef(draft), alive = useRef(true), sending = useRef(false)
  const [busy, setBusy] = useState(false), [importing, setImporting] = useState(false)
  const [failure, setFailure] = useState<{ error: unknown } | null>(null)
  const [fileError, setFileError] = useState<KnowledgeFileError['reason'] | null>(null)
  const [pendingLeave, setPendingLeave] = useState<{ proceed(): void; cancel?(): void } | null>(null)
  const pendingLeaveRef = useRef(pendingLeave)
  const fileRef = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<MarkdownEditorMode>('rich')
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    if (!state.data) return
    const doc = state.data
    original.current = { title: doc.title, content: doc.content, source_type: doc.source_type, file_name: doc.file_name ?? undefined, mime_type: doc.mime_type ?? undefined }
    if (doc.content.length > AUTO_KNOWLEDGE_PREVIEW_LENGTH) setMode('source')
    setDraft(original.current)
  }, [state.data])
  const saved = original.current
  const dirty = draft.content !== saved.content || draft.title !== saved.title || draft.file_name !== saved.file_name ||
    draft.mime_type !== saved.mime_type || draft.source_type !== saved.source_type
  const protectedDraft = dirty || busy || importing
  useEffect(() => { onProtectedChange?.(protectedDraft) }, [onProtectedChange, protectedDraft])
  useEffect(() => () => onProtectedChange?.(false), [onProtectedChange])
  useEffect(() => {
    if (!protectedDraft) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [protectedDraft])
  function requestLeave(proceed: () => void, cancel?: () => void) {
    if (sending.current || importing) return false
    if (dirty) { pendingLeaveRef.current = { proceed, cancel }; setPendingLeave(pendingLeaveRef.current) }
    else proceed()
    return true
  }
  useImperativeHandle(ref, () => ({ requestLeave }))
  const bytes = useMemo(() => new TextEncoder().encode(draft.content).length, [draft.content])
  const writeAllowed = scopeWritable && (!state.data || canEditKnowledgeDocument(state.data))
  const format = state.data?.file_type
  const plain = isPlainKnowledgeDocument({ ...draft, file_type: format })
  const usage = t('settings.knowledgeBases.bodyUsage', {
    used: bytes.toLocaleString(i18n.language),
    limit: KNOWLEDGE_DOCUMENT_MAX_BYTES.toLocaleString(i18n.language),
  })
  const disabled = busy || importing || state.loading
  const { field, reportInvalid } = useFormValidation(documentId ?? id)
  const titleIssue = draft.title.trim() ? undefined : t('settings.resources.fieldRequired', { field: t('settings.knowledgeBases.title') })
  const oversized = bytes > KNOWLEDGE_DOCUMENT_MAX_BYTES
  const contentIssue = oversized ? t('settings.knowledgeBases.contentLimit', { limit: (KNOWLEDGE_DOCUMENT_MAX_BYTES / 1024 ** 2).toLocaleString(i18n.language) }) : !draft.content.trim() ? t('settings.resources.fieldRequired', { field: t('settings.knowledgeBases.content') }) : undefined
  const titleField = field('kb-doc-title', titleIssue)
  const contentField = field('kb-doc-content', contentIssue, oversized)
  const contentDescription = [contentField.props['aria-describedby'], 'kb-doc-usage'].filter(Boolean).join(' ')
  const saveDisabled = disabled || !writeAllowed || Boolean(state.error) || Boolean(documentId && !state.data)
  const forbidden = writeAllowed ? '' : t('settings.knowledgeBases.writeForbidden')
  const failureText = failure ? knowledgeWriteError(failure.error, t, 'document') : ''
  async function save(form: HTMLFormElement) {
    if (saveDisabled || sending.current || pendingLeave) return
    if (titleIssue || contentIssue) {
      const revealSource = !titleIssue && !plain && mode === 'preview'
      const selector = titleIssue ? '#kb-doc-title' : '#kb-doc-content'
      reportInvalid(() => form.querySelector<HTMLElement>(selector), revealSource ? () => setMode('source') : undefined)
      return
    }
    const contentChanged = !documentId || draft.content !== original.current.content
    sending.current = true; setBusy(true); setFailure(null)
    try {
      const result = await client.saveDocument(id, { ...draft, title: draft.title.trim(), size_bytes: bytes, ...(!documentId ? { parent_id: parentId ?? null } : versioned ? { expected_revision: state.data!.revision } : {}) }, documentId)
      if (!alive.current) return
      original.current = draft
      toast.success(i18n.t(contentChanged && result.status === 'pending' ? 'settings.knowledgeBases.queued' : 'settings.knowledgeBases.documentSaved'))
      onSaved(result.id)
      onClose()
    } catch (error) {
      if (alive.current) { setFailure({ error }); onFailure?.() }
    } finally {
      sending.current = false
      if (alive.current) setBusy(false)
    }
  }
  return <>
    <form noValidate className="knowledge-document-editor" data-view={plain ? 'plain' : mode} aria-label={t(documentId ? 'settings.knowledgeBases.editDocument' : 'settings.knowledgeBases.createDocument')} onSubmit={event => { event.preventDefault(); void save(event.currentTarget) }} onKeyDown={event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); event.stopPropagation(); void save(event.currentTarget) }
    }}>
      <div className="knowledge-document-toolbar">
        {navigation ?? <span className="knowledge-breadcrumb">{t(documentId ? 'settings.knowledgeBases.editDocument' : 'settings.knowledgeBases.createDocument')}</span>}
        <div className="knowledge-document-actions">
          <span className="knowledge-editor-draft" data-dirty={dirty || undefined} role="status" aria-label={dirty ? t('settings.knowledgeBases.unsavedChanges') : undefined} title={dirty ? t('settings.knowledgeBases.unsavedChanges') : undefined}>{dirty && <><span aria-hidden="true" /><span>{t('settings.knowledgeBases.unsavedChanges')}</span></>}</span>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button type="button" size={mode !== 'rich' && !plain ? 'sm' : 'icon-sm'} variant="ghost" aria-label={t('settings.knowledgeBases.documentOptions')} title={t('settings.knowledgeBases.documentOptions')} className="knowledge-editor-options" />}>
              {mode !== 'rich' && !plain ? <><HugeiconsIcon icon={mode === 'source' ? CodeIcon : ViewIcon} size={15} /><span>{t('settings.knowledgeBases.editor.' + mode)}</span></> : <HugeiconsIcon icon={MoreHorizontalIcon} size={17} />}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="knowledge-editor-menu">
              {!plain && <><DropdownMenuRadioGroup value={mode} onValueChange={value => setMode(value as MarkdownEditorMode)} aria-label={t('settings.knowledgeBases.editorView')}>
                {(['rich', 'source', 'preview'] as const).map(view => <DropdownMenuRadioItem closeOnClick key={view} value={view}><HugeiconsIcon icon={view === 'rich' ? TextFontIcon : view === 'source' ? CodeIcon : ViewIcon} size={16} />{t('settings.knowledgeBases.editor.' + view)}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup><DropdownMenuSeparator /></>}
              <DropdownMenuItem aria-describedby="kb-doc-import-hint" disabled={disabled || !writeAllowed} onClick={() => fileRef.current?.click()}><HugeiconsIcon icon={Upload01Icon} size={16} />{t('settings.knowledgeBases.import')}</DropdownMenuItem>
              <p id="kb-doc-import-hint" className="knowledge-editor-import-hint">{t('settings.knowledgeBases.fileHint')}</p>
              <div className="knowledge-editor-menu-note"><span>{plain ? format?.toUpperCase() || 'TXT' : 'Markdown'}</span><span>{usage}</span></div>
            </DropdownMenuContent>
          </DropdownMenu>
          {onFocusChange && <KnowledgeFocusButton focused={focused} onToggle={onFocusChange} />}
          <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => requestLeave(onClose)}>{t('settings.common.cancel')}</Button>
          <Button type="submit" size="sm" title={t(documentId ? versioned ? 'settings.knowledgeBases.documentEditHint' : 'settings.knowledgeBases.documentLegacyEditHint' : 'settings.knowledgeBases.writeHint')} disabled={saveDisabled}>{busy && <Spinner />}{t(busy ? 'settings.common.saving' : 'settings.common.save')}</Button>
        </div>
      </div>
      <div className="knowledge-editor-heading">
        <Textarea dir="auto" {...titleField.props} rows={1} aria-label={t('settings.knowledgeBases.title')} placeholder={t('settings.knowledgeBases.titlePlaceholder')} value={draft.title} maxLength={200} disabled={disabled} readOnly={!writeAllowed} onChange={event => setDraft(value => ({ ...value, title: event.target.value.replace(/[\r\n]+/g, ' ') }))} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); document.getElementById('kb-doc-content')?.focus() } }} required />
        {titleField.error}
      </div>
      <span id="kb-doc-usage" className="sr-only">{usage}</span>
      <input ref={fileRef} type="file" className="hidden" accept=".md,.markdown,.txt" onChange={event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (!file || disabled || !writeAllowed) return
        setImporting(true); setFileError(null)
        void readKnowledgeFile(file).then(value => {
          if (!alive.current) return
          if (value.content.length > AUTO_KNOWLEDGE_PREVIEW_LENGTH) setMode('source')
          setDraft({ ...value, source_type: original.current.source_type })
        }).catch((error: unknown) => {
          if (alive.current) setFileError(error instanceof KnowledgeFileError ? error.reason : 'unreadable')
        }).finally(() => { if (alive.current) setImporting(false) })
      }} />
      {forbidden && <p className="knowledge-editor-error" role="alert">{forbidden}</p>}
      {failureText && failureText !== forbidden && <p className="knowledge-editor-error" role="alert">{failureText}</p>}
      {fileError && <p className="knowledge-editor-error" role="alert">{t('settings.knowledgeBases.fileErrors.' + fileError)}</p>}
      {contentField.props['aria-invalid'] && <p id="kb-doc-content-error" className="knowledge-editor-error" role="alert">{contentIssue}</p>}
      {state.error ? <KnowledgeError error={state.error} onRetry={state.refresh} /> : state.loading ? <KnowledgeLoading documents /> :
        plain ? <Textarea dir="auto" id="kb-doc-content" aria-label={t('settings.knowledgeBases.content')} aria-describedby={contentDescription} aria-invalid={contentField.props['aria-invalid']} readOnly={disabled || !writeAllowed} value={draft.content} onChange={event => setDraft(value => ({ ...value, content: event.target.value }))} className="knowledge-editor-plain" />
          : <MarkdownEditor view={{ mode, onChange: setMode }} images={images} fill id="kb-doc-content" label={t('settings.knowledgeBases.content')} describedBy={contentDescription} invalid={contentField.props['aria-invalid']} disabled={disabled || !writeAllowed} value={draft.content} onChange={content => setDraft(value => ({ ...value, content }))} labels={key => t('settings.knowledgeBases.editor.' + key)} />}
    </form>
    <AlertDialog open={Boolean(pendingLeave)} onOpenChange={open => { if (!open) { pendingLeaveRef.current?.cancel?.(); pendingLeaveRef.current = null; setPendingLeave(null) } }}><AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>{t('settings.knowledgeBases.discardTitle')}</AlertDialogTitle><AlertDialogDescription>{t('settings.knowledgeBases.discardHint')}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>{t('settings.knowledgeBases.keepEditing')}</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { const pending = pendingLeaveRef.current; pendingLeaveRef.current = null; setPendingLeave(null); pending?.proceed() }}>{t('settings.knowledgeBases.discard')}</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
  </>
}
