/**
 * [INPUT]: 依赖知识库客户端、查询生命周期和共享资源弹窗。
 * [OUTPUT]: 提供知识库编辑删除、文件夹表单、文档编辑和文本文件导入；正文编辑显示 UTF-8 容量。
 * [POS]: 知识库表单边界；保留读取时的 ETag/文档版本，冲突与权限撤回不覆盖草稿，保存回传节点 ID。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KNOWLEDGE_DOCUMENT_MAX_BYTES } from '@monkeyai/protocol'
import type { KnowledgeDocumentInput, KnowledgeDocumentSummary } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { readKnowledgeFile, type KnowledgeClient } from '@/services/knowledge-bases'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { knowledgeWrite } from '@/features/settings/knowledge-permissions'
import { ResourceDialog } from '../ResourceEditor'

type DialogProps = { client: KnowledgeClient; onClose(): void; onSaved(nodeId?: string): void }
type ContentAccess = { versioned?: boolean; writeAllowed?: boolean; onFailure?(): void }

export function KnowledgeBaseDialog({ client, id, remove = false, onClose, onSaved }: DialogProps & { id?: string; remove?: boolean }) {
  const { t } = useTranslation()
  const load = useCallback(() => id ? client.get(id) : Promise.resolve(null), [client, id])
  const state = useKnowledgeQuery(load)
  const allowed = state.data?.resource.permissions === undefined || state.data.resource.permissions?.[remove ? 'can_delete_knowledge_base' : 'can_manage_knowledge_base'] === true
  const [name, setName] = useState(''), [description, setDescription] = useState('')
  useEffect(() => { if (state.data) { setName(state.data.resource.name); setDescription(state.data.resource.description) } }, [state.data])
  return <ResourceDialog title={remove ? t('settings.resources.deleteTitle', { name }) : t(id ? 'settings.knowledgeBases.edit' : 'settings.knowledgeBases.create')}
    description={remove ? t('settings.knowledgeBases.deleteHint') : undefined} destructive={remove}
    onClose={onClose} onSaved={onSaved} loading={state.loading} error={state.error} reload={state.refresh}
    valid={allowed && Boolean(name.trim()) && (!id || Boolean(state.data))}
    onSave={() => remove ? client.remove(id!, state.data!.etag) : client.save({ name: name.trim(), description }, id, state.data?.etag)}>
    {!allowed && <p role="alert" className="text-sm text-destructive">{t('settings.knowledgeBases.writeForbidden')}</p>}
    {!remove && <>
      <Field><FieldLabel htmlFor="kb-name">{t('settings.resources.name')}</FieldLabel><Input id="kb-name" value={name} maxLength={200} onChange={event => setName(event.target.value)} required /></Field>
      <Field><FieldLabel htmlFor="kb-description">{t('settings.knowledgeBases.description')}</FieldLabel><Textarea id="kb-description" value={description} maxLength={16000} onChange={event => setDescription(event.target.value)} rows={4} /></Field>
    </>}
  </ResourceDialog>
}

export function KnowledgeDocumentDialog({ client, id, documentId, parentId, onClose, onSaved, versioned = false, writeAllowed = true, onFailure }: DialogProps & ContentAccess & { id: string; documentId?: string; parentId?: string | null }) {
  const { t } = useTranslation()
  const load = useCallback(() => documentId ? client.document(id, documentId) : Promise.resolve(null), [client, id, documentId])
  const state = useKnowledgeQuery(load)
  const [draft, setDraft] = useState<KnowledgeDocumentInput>({ title: '', content: '', source_type: 'text', mime_type: 'text/markdown' })
  const [importing, setImporting] = useState(false), [fileError, setFileError] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null), alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    if (state.data) {
      const doc = state.data
      setDraft({ title: doc.title, content: doc.content, source_type: doc.source_type, file_name: doc.file_name ?? undefined, mime_type: doc.mime_type ?? undefined })
    }
  }, [state.data])
  const savedId = useRef<string | undefined>(undefined)
  const contentBytes = new TextEncoder().encode(draft.content).length
  return <ResourceDialog title={t(documentId ? 'settings.knowledgeBases.editDocument' : 'settings.knowledgeBases.createDocument')}
    description={t(documentId ? versioned ? 'settings.knowledgeBases.documentEditHint' : 'settings.knowledgeBases.documentLegacyEditHint' : 'settings.knowledgeBases.writeHint')}
    onClose={onClose} onSaved={() => onSaved(savedId.current)} loading={state.loading || importing} error={state.error} reload={state.refresh} reloadOnFailure={() => false}
    successText={t('settings.knowledgeBases.queued')} wide
    valid={writeAllowed && Boolean(draft.title.trim() && draft.content.trim()) && contentBytes <= KNOWLEDGE_DOCUMENT_MAX_BYTES && (!documentId || Boolean(state.data))}
    onSave={async () => { savedId.current = (await knowledgeWrite(() => client.saveDocument(id, { ...draft, ...(!documentId ? { parent_id: parentId ?? null } : versioned ? { expected_revision: state.data!.revision } : {}), title: draft.title.trim(), size_bytes: contentBytes }, documentId), t, onFailure)).id }}>
    {!writeAllowed && <p role="alert" className="text-sm text-destructive">{t('settings.knowledgeBases.writeForbidden')}</p>}
    <div className="knowledge-import">
      <Button type="button" size="sm" variant="outline" onClick={() => fileRef.current?.click()}>{t('settings.knowledgeBases.import')}</Button>
      <input ref={fileRef} type="file" className="hidden" accept=".md,.markdown,.txt,text/plain,text/markdown" onChange={event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (!file) return
        setImporting(true); setFileError(false)
        void readKnowledgeFile(file).then(value => { if (alive.current) setDraft(value) }).catch(() => { if (alive.current) setFileError(true) }).finally(() => { if (alive.current) setImporting(false) })
      }} />
      <p className="text-xs text-muted-foreground">{t('settings.knowledgeBases.fileHint')}</p>
      {fileError && <p role="alert" className="text-sm text-destructive">{t('settings.knowledgeBases.fileInvalid')}</p>}
    </div>
    <Field><FieldLabel htmlFor="kb-doc-title">{t('settings.knowledgeBases.title')}</FieldLabel><Input id="kb-doc-title" value={draft.title} maxLength={200} onChange={event => setDraft(value => ({ ...value, title: event.target.value }))} required /></Field>
    <Field><div className="flex items-center justify-between gap-3"><FieldLabel htmlFor="kb-doc-content">{t('settings.knowledgeBases.content')}</FieldLabel><span id="kb-doc-usage" className="text-xs tabular-nums text-muted-foreground">{(contentBytes / 1024).toFixed(1)} / {KNOWLEDGE_DOCUMENT_MAX_BYTES / 1024} KiB</span></div><Textarea id="kb-doc-content" aria-describedby="kb-doc-usage" aria-invalid={contentBytes > KNOWLEDGE_DOCUMENT_MAX_BYTES || undefined} value={draft.content} onChange={event => setDraft(value => ({ ...value, content: event.target.value }))} rows={14} className="knowledge-document-content font-mono" /></Field>
    {contentBytes > KNOWLEDGE_DOCUMENT_MAX_BYTES && <p role="alert" className="text-sm text-destructive">{t('settings.knowledgeBases.contentLimit')}</p>}
  </ResourceDialog>
}

export function KnowledgeFolderDialog({ client, id, folder, parentId, onClose, onSaved, versioned = false, writeAllowed = true, onFailure }: DialogProps & ContentAccess & { id: string; folder?: KnowledgeDocumentSummary; parentId?: string | null }) {
  const { t } = useTranslation()
  const [title, setTitle] = useState(folder?.title ?? '')
  const savedId = useRef<string | undefined>(undefined)
  return <ResourceDialog title={t(folder ? 'settings.knowledgeBases.renameFolder' : 'settings.knowledgeBases.createFolder')} onClose={onClose} onSaved={() => onSaved(savedId.current)} valid={writeAllowed && Boolean(title.trim())}
    onSave={async () => { savedId.current = (await knowledgeWrite(() => client.saveDocument(id, { title: title.trim(), node_type: 'folder', source_type: 'text', content: '', ...(!folder ? { parent_id: parentId ?? null } : versioned ? { expected_revision: folder.revision } : {}) }, folder?.id), t, onFailure)).id }}>
    {!writeAllowed && <p role="alert" className="text-sm text-destructive">{t('settings.knowledgeBases.writeForbidden')}</p>}
    <Field><FieldLabel htmlFor="kb-folder-name">{t('settings.knowledgeBases.folderName')}</FieldLabel><Input id="kb-folder-name" value={title} maxLength={200} onChange={event => setTitle(event.target.value)} required /></Field>
  </ResourceDialog>
}
