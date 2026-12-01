/**
 * [INPUT]: 依赖知识库客户端、查询生命周期、共享头像、必填字段与资源弹窗。
 * [OUTPUT]: 提供知识库元信息、图标草稿、文件夹表单与文档重命名；图标随元信息保存，文档正文交给原地编辑器。
 * 编辑先读作者详情并回填草稿；删除可使用打开时的目录版本。
 * [POS]: 知识库表单边界；保留读取时的 ETag 或目录节点版本，冲突与权限撤回不覆盖草稿，保存回传节点 ID。文件夹写入失败的原因随界面语言显示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { KnowledgeBase, KnowledgeDocumentSummary } from '@monkeyai/protocol'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { Textarea } from '@monkeyai/ui/components/textarea'
import type { KnowledgeClient } from '@/services/knowledge-bases'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { knowledgeWrite, knowledgeWriteError } from '@/features/settings/knowledge-permissions'
import { KnowledgeBaseIcon } from '@/features/settings/KnowledgeBaseIcon'
import { ResourceDialog } from '../ResourceEditor'
import { ResourceTextField } from '../ResourceForm'
import { ResourceAvatarField } from '../ResourceAvatarField'
import { resourceForEditing, resourceEditVersion } from '@monkeyai/protocol/resource-reviews'

type DialogProps = { client: KnowledgeClient; onClose(): void; onSaved(nodeId?: string): void }
type ContentAccess = { versioned?: boolean; writeAllowed?: boolean; onFailure?(): void }

export function KnowledgeBaseDialog({ client, id, initial, remove = false, onClose, onSaved }: DialogProps & { id?: string; initial?: KnowledgeBase; remove?: boolean }) {
  const { t } = useTranslation()
  // 编辑读取作者最新提交的内容。删除固定用户打开弹窗时看到的版本。
  const [readDetail, setReadDetail] = useState(!remove || !initial || initial.id !== id || !Number.isSafeInteger(initial.revision) || initial.revision < 1)
  const load = useCallback(() => {
    if (!id) return Promise.resolve(null)
    if (readDetail || !initial) return client.get(id, !remove)
    return Promise.resolve({ resource: initial, etag: `"${initial.revision}"` })
  }, [client, id, initial, readDetail, remove])
  const state = useKnowledgeQuery(load)
  const allowed = state.data?.resource.permissions === undefined || state.data.resource.permissions?.[remove ? 'can_delete_knowledge_base' : 'can_manage_knowledge_base'] === true
  const [name, setName] = useState(''), [description, setDescription] = useState('')
  const [avatar, setAvatar] = useState<string>(), [preparingAvatar, setPreparingAvatar] = useState(false)
  useEffect(() => {
    if (state.data) {
      const resource = remove ? state.data.resource : resourceForEditing(state.data.resource)
      setName(resource.name); setDescription(resource.description ?? '')
    }
    setAvatar(undefined); setPreparingAvatar(false)
  }, [state.data, remove])
  return <ResourceDialog review={remove ? undefined : state.data?.resource} memberWrite={!remove} title={remove ? t('settings.resources.deleteTitle', { name }) : t(id ? 'settings.knowledgeBases.edit' : 'settings.knowledgeBases.create')}
    description={remove ? t('settings.knowledgeBases.deleteHint') : undefined} destructive={remove}
    onClose={onClose} onSaved={onSaved} loading={state.loading} error={state.error} reload={() => readDetail ? state.refresh() : setReadDetail(true)}
    validateFields={!remove} valid={allowed && !preparingAvatar && (!id || Boolean(state.data)) && (!remove || Boolean(name.trim() && state.data?.etag))}
    onSave={() => remove ? client.remove(id!, state.data!.etag!) : client.save({ name: name.trim(), description, ...(avatar !== undefined ? { avatar } : {}) }, id, resourceEditVersion(state.data))}>
    {!allowed && <p role="alert" className="text-sm text-destructive">{t('settings.knowledgeBases.editPermissionRequired')}</p>}
    {!remove && <>
      <div className="resource-avatar-identity">
        <ResourceAvatarField key={state.data?.etag ?? 'new'} translationKey="settings.knowledgeBases.avatar" disabled={!allowed}
          preview={avatar ? <img src={avatar} alt="" className="size-full rounded-[inherit] object-contain" /> : <span className="flex size-full items-center justify-center rounded-[inherit] bg-muted/60 text-muted-foreground"><KnowledgeBaseIcon kb={state.data?.resource ?? { id: '' }} size={32} /></span>}
          hasImage={Boolean(avatar || state.data?.resource.avatar_path)} onPick={setAvatar} onBusy={setPreparingAvatar}
          onClear={avatar !== undefined ? () => setAvatar(undefined) : undefined} />
        <ResourceTextField id="kb-name" label={t('settings.resources.name')} value={name} maxLength={200} onChange={event => setName(event.target.value)} />
      </div>
      <Field><FieldLabel htmlFor="kb-description">{t('settings.knowledgeBases.description')}</FieldLabel><Textarea id="kb-description" value={description} maxLength={16000} onChange={event => setDescription(event.target.value)} rows={4} /></Field>
    </>}
  </ResourceDialog>
}

export function KnowledgeNodeNameDialog({ client, id, node, parentId, onClose, onSaved, versioned = false, writeAllowed = true, onFailure }: DialogProps & ContentAccess & { id: string; node?: KnowledgeDocumentSummary; parentId?: string | null }) {
  const { t } = useTranslation()
  const [title, setTitle] = useState(node?.title ?? '')
  const savedId = useRef<string | undefined>(undefined)
  const folder = !node || node.node_type === 'folder'
  async function save() {
    const name = title.trim()
    const revision = versioned ? node?.revision : undefined
    const result = await knowledgeWrite(() => node && !folder
      ? client.renameDocument(id, node.id, name, revision)
      : client.saveDocument(id, { title: name, node_type: 'folder', source_type: 'text', content: '', ...(!node ? { parent_id: parentId ?? null } : { expected_revision: revision }) }, node?.id), onFailure)
    savedId.current = result.id
  }
  return <ResourceDialog title={t(node ? 'settings.knowledgeBases.rename' : 'settings.knowledgeBases.createFolder')} onClose={onClose} onSaved={() => onSaved(savedId.current)} formatFailure={knowledgeWriteError} validateFields valid={writeAllowed && (!node || title.trim() !== node.title)} onSave={save}>
    {!writeAllowed && <p role="alert" className="text-sm text-destructive">{t('settings.knowledgeBases.editPermissionRequired')}</p>}
    <ResourceTextField id={folder ? 'kb-folder-name' : 'kb-document-name'} label={t(folder ? 'settings.knowledgeBases.folderName' : 'settings.knowledgeBases.importTitle')} value={title} maxLength={200} onChange={event => setTitle(event.target.value)} />
  </ResourceDialog>
}
