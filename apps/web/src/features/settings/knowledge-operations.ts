/**
 * [INPUT]: 依赖完整目录树、目录搜索比较键与用户选择的拖放位置或批量节点。
 * [OUTPUT]: 推导移动父节点、相邻节点、合法目标和去重后的批量根节点；筛选祖先不自动选中。
 * [POS]: 知识库操作纯数据层；筛选视图不能用于计算真实同级顺序。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { KnowledgeDocumentMove, KnowledgeDocumentStatus } from '@monkeyai/protocol'
import { knowledgeNodePath, knowledgeSearchText, type KnowledgeTreeNode } from './knowledge-tree'

export type KnowledgeDropPosition = 'before' | 'inside' | 'after'

export function knowledgeSelectionRoots(tree: KnowledgeTreeNode[], ids: string[]): string[] {
  const selected = new Set(ids)
  return [...selected].filter(id => {
    const path = knowledgeNodePath(tree, id)
    return path.length && !path.slice(0, -1).some(node => selected.has(node.id))
  })
}

export function canMoveKnowledgeNodes(tree: KnowledgeTreeNode[], ids: string[], parentId: string | null): boolean {
  if (!ids.length || ids.some(id => !knowledgeNodePath(tree, id).length)) return false
  if (parentId === null) return true
  const path = knowledgeNodePath(tree, parentId)
  return path.at(-1)?.node_type === 'folder' && !path.some(node => ids.includes(node.id))
}

export function knowledgeDrop(tree: KnowledgeTreeNode[], id: string, targetId: string | null, position: KnowledgeDropPosition): KnowledgeDocumentMove | null {
  if (id === targetId) return null
  const targetPath = targetId ? knowledgeNodePath(tree, targetId) : []
  const target = targetPath.at(-1)
  if (targetId && !target) return null
  if (position === 'inside' && target && target.node_type !== 'folder') return null
  const parentId = position === 'inside' ? targetId : targetPath.at(-2)?.id ?? null
  if (!canMoveKnowledgeNodes(tree, [id], parentId)) return null
  const parent = parentId ? knowledgeNodePath(tree, parentId).at(-1) : undefined
  const siblings = (parent?.children ?? tree).filter(node => node.id !== id)
  const targetIndex = siblings.findIndex(node => node.id === targetId)
  const index = position === 'inside' ? siblings.length : targetIndex + (position === 'after' ? 1 : 0)
  const reordered = siblings.map(node => node.id)
  reordered.splice(index, 0, id)
  const original = (parent?.children ?? tree).map(node => node.id)
  if (reordered.join(',') === original.join(',')) return null
  return { parent_id: parentId, ...(siblings[index - 1] ? { prev_id: siblings[index - 1].id } : {}), ...(siblings[index] ? { next_id: siblings[index].id } : {}) }
}

/** 筛选保留的祖先只作导航，不能因“选择结果”而递归删除无关内容。 */
export function knowledgeSelectableIds(nodes: KnowledgeTreeNode[], query: string, status: KnowledgeDocumentStatus | ''): string[] {
  const text = knowledgeSearchText(query.trim())
  return nodes.flatMap(node => {
    const selectable = node.node_type !== 'folder' || (!status && knowledgeSearchText(node.title).includes(text))
    return [...(selectable ? [node.id] : []), ...knowledgeSelectableIds(node.children, query, status)]
  })
}
