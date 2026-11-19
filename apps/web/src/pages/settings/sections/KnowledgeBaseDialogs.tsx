/**
 * [INPUT]: 依赖知识库客户端、查询生命周期、共享头像字段与资源弹窗。
 * [OUTPUT]: 提供知识库元信息、图标草稿与文件夹表单；图标随元信息保存，文档正文交给原地编辑器。
 * 目录行含有效版本时用该版本填表，冲突后重读。
 * [POS]: 知识库表单边界；保留读取时的 ETag/文件夹版本，冲突与权限撤回不覆盖草稿，保存回传节点 ID。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { KnowledgeBase, KnowledgeDocumentSummary } from '@monkeyai/protocol'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Textarea } from '@monkeyai/ui/components/textarea'
import type { KnowledgeClient } from '@/services/knowledge-bases'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { knowledgeWrite } from '@/features/settings/knowledge-permissions'
import { KnowledgeBaseIcon } from '@/features/settings/KnowledgeBaseIcon'
import { ResourceDialog } from '../ResourceEditor'
import { ResourceAvatarField } from '../ResourceAvatarField'

type DialogProps = { client: KnowledgeClient; onClose(): void; onSaved(nodeId?: string): void }
type ContentAccess = { versioned?: boolean; writeAllowed?: boolean; onFailure?(): void }

export function KnowledgeBaseDialog({ client, id, initial, remove = false, onClose, onSaved }: DialogProps & { id?: string; initial?: KnowledgeBase; remove?: boolean }) {
  const { t } = useTranslation()
  // 使用打开时看到的版本。发生冲突后，用户可以重读详情再确认。
  const [readDetail, setReadDetail] = useState(!initial || initial.id !== id || typeof initial.name !== 'string' || typeof initial.description !== 'string' || !Number.isSafeInteger(initial.revision) || initial.revision < 1)
  const load = useCallback(() => {
    if (!id) return Promise.resolve(null)
    if (readDetail || !initial) return client.get(id)
    return Promise.resolve({ resource: initial, etag: `"${initial.revision}"` })
  }, [client, id, initial, readDetail])
  const state = useKnowledgeQuery(load)
  const allowed = state.data?.resource.permissions === undefined || state.data.resource.permissions?.[remove ? 'can_delete_knowledge_base' : 'can_manage_knowledge_base'] === true
  const [name, setName] = useState(''), [description, setDescription] = useState('')
  const [avatar, setAvatar] = useState<string>(), [preparingAvatar, setPreparingAvatar] = useState(false)
  useEffect(() => {
    if (state.data) { setName(state.data.resource.name); setDescription(state.data.resource.description) }
    setAvatar(undefined); setPreparingAvatar(false)
  }, [state.data])
  return <ResourceDialog title={remove ? t('settings.resources.deleteTitle', { name }) : t(id ? 'settings.knowledgeBases.edit' : 'settings.knowledgeBases.create')}
    description={remove ? t('settings.knowledgeBases.deleteHint') : undefined} destructive={remove}
    onClose={onClose} onSaved={onSaved} loading={state.loading} error={state.error} reload={() => readDetail ? state.refresh() : setReadDetail(true)}
    valid={allowed && !preparingAvatar && Boolean(name.trim()) && (!id || Boolean(state.data))}
    onSave={() => remove ? client.remove(id!, state.data!.etag) : client.save({ name: name.trim(), description, ...(avatar !== undefined ? { avatar } : {}) }, id, state.data?.etag)}>
    {!allowed && <p role="alert" className="text-sm text-destructive">{t('settings.knowledgeBases.writeForbidden')}</p>}
    {!remove && <>
      <div className="resource-avatar-identity">
        <ResourceAvatarField key={state.data?.etag ?? 'new'} translationKey="settings.knowledgeBases.avatar" disabled={!allowed}
          preview={avatar ? <img src={avatar} alt="" className="size-full rounded-[inherit] object-contain" /> : <span className="flex size-full items-center justify-center rounded-[inherit] bg-muted/60 text-muted-foreground"><KnowledgeBaseIcon kb={state.data?.resource ?? { id: '' }} size={32} /></span>}
          hasImage={Boolean(avatar || state.data?.resource.avatar_path)} onPick={setAvatar} onBusy={setPreparingAvatar}
          onClear={avatar !== undefined ? () => setAvatar(undefined) : undefined} />
        <Field><FieldLabel htmlFor="kb-name">{t('settings.resources.name')}</FieldLabel><Input id="kb-name" value={name} maxLength={200} onChange={event => setName(event.target.value)} required /></Field>
      </div>
      <Field><FieldLabel htmlFor="kb-description">{t('settings.knowledgeBases.description')}</FieldLabel><Textarea id="kb-description" value={description} maxLength={16000} onChange={event => setDescription(event.target.value)} rows={4} /></Field>
    </>}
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
