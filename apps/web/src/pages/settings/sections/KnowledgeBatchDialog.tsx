/**
 * [INPUT]: 依赖账号批量接口、完整目录和选中节点快照。
 * [OUTPUT]: 提供移动目标、递归删除确认与逐项失败反馈；重试只提交失败项及操作开始时的版本。
 * [POS]: 知识库批量写入边界；目录刷新由页面负责，后代随选中祖先一起移动或删除。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KNOWLEDGE_BATCH_LIMIT, type KnowledgeDocumentBatchResult } from '@monkeyai/protocol'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import type { KnowledgeClient } from '@/services/knowledge-bases'
import { canMoveKnowledgeNodes, knowledgeSelectionRoots } from '@/features/settings/knowledge-operations'
import { knowledgeNodePath, type KnowledgeTreeNode } from '@/features/settings/knowledge-tree'
import { knowledgeWrite, knowledgeWriteError } from '@/features/settings/knowledge-permissions'
import { ResourceDialog } from '../ResourceEditor'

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
  const folders: { id: string; label: string }[] = []
  function visit(nodes: KnowledgeTreeNode[], path: string[]) {
    for (const node of nodes) {
      if (node.node_type !== 'folder') continue
      const names = [...path, node.title]
      if (canMoveKnowledgeNodes(tree, pending, node.id)) folders.push({ id: node.id, label: names.join(' / ') })
      visit(node.children, names)
    }
  }
  visit(tree, [])
  const parentId = target === 'root' ? null : target
  return <ResourceDialog title={t('settings.knowledgeBases.' + (action === 'move' ? 'moveSelected' : 'deleteSelected'))}
    description={t(action === 'delete' ? 'settings.knowledgeBases.batchDeleteHint' : 'settings.knowledgeBases.batchMoveHint', { count: pending.length })}
    onClose={onClose} destructive={action === 'delete'} submitLabel={t(action === 'move' ? 'settings.knowledgeBases.move' : 'settings.common.remove')}
    successText={t('settings.knowledgeBases.operationComplete')}
    valid={writeAllowed && pending.length > 0 && pending.length <= KNOWLEDGE_BATCH_LIMIT && (action === 'delete' || canMoveKnowledgeNodes(tree, pending, parentId))}
    onSave={async () => {
      const result = await knowledgeWrite(() => client.batchDocuments(kbId, { action, ids: pending, ...(action === 'move' ? { parent_id: parentId } : {}), ...(versioned ? { expected_revisions: Object.fromEntries(pending.map(id => [id, revisions[id]!])) } : {}) }), t, onFailure)
      setFailures(result.failed)
      setPending(result.failed.map(item => item.id))
      onResult(result)
      if (result.failed.length) throw new Error(t('settings.knowledgeBases.batchPartial', { succeeded: result.succeeded.length, failed: result.failed.length }))
    }}>
    {!writeAllowed && <p role="alert" className="text-sm text-destructive">{t('settings.knowledgeBases.writeForbidden')}</p>}
    {action === 'move' && <Field><FieldLabel>{t('settings.knowledgeBases.destination')}</FieldLabel>
      <Select value={target} onValueChange={value => { if (value) setTarget(value) }}>
        <SelectTrigger aria-label={t('settings.knowledgeBases.destination')}><SelectValue>{target === 'root' ? t('settings.knowledgeBases.allMaterials') : folders.find(folder => folder.id === target)?.label}</SelectValue></SelectTrigger>
        <SelectContent><SelectItem value="root">{t('settings.knowledgeBases.allMaterials')}</SelectItem>{folders.map(folder => <SelectItem key={folder.id} value={folder.id}>{folder.label}</SelectItem>)}</SelectContent>
      </Select>
    </Field>}
    <ul className="knowledge-operation-items">{pending.map(id => <li key={id}>{knowledgeNodePath(tree, id).map(node => node.title).join(' / ') || id}</li>)}</ul>
    {failures.length > 0 && <ul className="knowledge-operation-failures" aria-live="polite">{failures.map(item => <li key={item.id}>{knowledgeNodePath(tree, item.id).at(-1)?.title ?? item.id}：{knowledgeWriteError(item.reason, t)}</li>)}</ul>}
  </ResourceDialog>
}
