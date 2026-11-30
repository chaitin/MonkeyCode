/**
 * [INPUT]: 依赖账号批量接口、完整目录和选中节点快照。
 * [OUTPUT]: 提供移动目标、递归删除确认与逐项失败反馈；重试只提交失败项及操作开始时的版本。
 * [POS]: 知识库批量写入边界；目录刷新由页面负责，后代随选中祖先一起移动或删除。部分失败保留本次成功数和失败项，切换语言时重绘摘要。路径逐段隔离文字方向。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Fragment, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KNOWLEDGE_BATCH_LIMIT, type KnowledgeDocumentBatchResult } from '@monkeyai/protocol'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import type { KnowledgeClient } from '@/services/knowledge-bases'
import { canMoveKnowledgeNodes, knowledgeSelectionRoots } from '@/features/settings/knowledge-operations'
import { knowledgeNodePath, type KnowledgeTreeNode } from '@/features/settings/knowledge-tree'
import { knowledgeWrite, knowledgeWriteError } from '@/features/settings/knowledge-permissions'
import { ResourceDialog } from '../ResourceEditor'

class PartialBatchError extends Error {
  constructor(readonly result: KnowledgeDocumentBatchResult) { super('kb_batch_partial') }
}

function FolderPath({ names }: { names: string[] }) {
  return <bdi dir="ltr">{names.map((name, index) =>
    <Fragment key={index}>{index > 0 && ' / '}<bdi dir="auto">{name}</bdi></Fragment>
  )}</bdi>
}

export function KnowledgeBatchDialog({ client, kbId, tree, ids, action, onClose, onResult, versioned = false, writeAllowed = true, onFailure }: {
  client: KnowledgeClient; kbId: string; tree: KnowledgeTreeNode[]; ids: string[]; action: 'move' | 'delete'
  versioned?: boolean; writeAllowed?: boolean; onFailure?(): void
  onClose(): void; onResult(result: KnowledgeDocumentBatchResult): void
}) {
  const { t } = useTranslation()
  const [pending, setPending] = useState(() => knowledgeSelectionRoots(tree, ids))
  const [revisions] = useState(() => Object.fromEntries(ids.map(id => [id, knowledgeNodePath(tree, id).at(-1)?.revision])))
  const [failures, setFailures] = useState<KnowledgeDocumentBatchResult['failed']>([])
  const [target, setTarget] = useState('root')
  const folders: { id: string; names: string[] }[] = []
  function visit(nodes: KnowledgeTreeNode[], path: string[]) {
    for (const node of nodes) {
      if (node.node_type !== 'folder') continue
      const names = [...path, node.title]
      if (canMoveKnowledgeNodes(tree, pending, node.id)) folders.push({ id: node.id, names })
      visit(node.children, names)
    }
  }
  visit(tree, [])
  const destination = folders.find(folder => folder.id === target)
  function itemPath(id: string) {
    const names = knowledgeNodePath(tree, id).map(node => node.title)
    return <FolderPath names={names.length ? names : [id]} />
  }
  const parentId = target === 'root' ? null : target
  return <ResourceDialog title={t('settings.knowledgeBases.' + (action === 'move' ? 'moveSelected' : 'deleteSelected'))}
    description={t(action === 'delete' ? 'settings.knowledgeBases.batchDeleteHint' : 'settings.knowledgeBases.batchMoveHint', { count: pending.length })}
    onClose={onClose} destructive={action === 'delete'} submitLabel={t(action === 'move' ? 'settings.knowledgeBases.move' : 'settings.common.remove')}
    successText={t('settings.knowledgeBases.operationComplete')}
    formatFailure={(error, translate) => error instanceof PartialBatchError
      ? translate('settings.knowledgeBases.batchPartial', { succeeded: error.result.succeeded.length, failed: error.result.failed.length })
      : knowledgeWriteError(error, translate)}
    valid={writeAllowed && pending.length > 0 && pending.length <= KNOWLEDGE_BATCH_LIMIT && (action === 'delete' || canMoveKnowledgeNodes(tree, pending, parentId))}
    onSave={async () => {
      const result = await knowledgeWrite(() => client.batchDocuments(kbId, { action, ids: pending, ...(action === 'move' ? { parent_id: parentId } : {}), ...(versioned ? { expected_revisions: Object.fromEntries(pending.map(id => [id, revisions[id]!])) } : {}) }), onFailure)
      setFailures(result.failed)
      setPending(result.failed.map(item => item.id))
      onResult(result)
      if (result.failed.length) throw new PartialBatchError(result)
    }}>
    {!writeAllowed && <p role="alert" className="text-sm text-destructive">{t('settings.knowledgeBases.editPermissionRequired')}</p>}
    {action === 'move' && <Field><FieldLabel>{t('settings.knowledgeBases.destination')}</FieldLabel>
      <Select value={target} onValueChange={value => { if (value) setTarget(value) }}>
        <SelectTrigger aria-label={t('settings.knowledgeBases.destination')}><SelectValue>{target === 'root' ? t('settings.knowledgeBases.allMaterials') : destination && <FolderPath names={destination.names} />}</SelectValue></SelectTrigger>
        <SelectContent><SelectItem value="root">{t('settings.knowledgeBases.allMaterials')}</SelectItem>{folders.map(folder => <SelectItem key={folder.id} value={folder.id}><FolderPath names={folder.names} /></SelectItem>)}</SelectContent>
      </Select>
    </Field>}
    <ul className="knowledge-operation-items">{pending.map(id => <li key={id}>{itemPath(id)}</li>)}</ul>
    {failures.length > 0 && <ul className="knowledge-operation-failures" aria-live="polite">{failures.map(item => <li key={item.id}>{itemPath(item.id)}<div>{knowledgeWriteError(item.reason, t)}</div></li>)}</ul>}
  </ResourceDialog>
}
