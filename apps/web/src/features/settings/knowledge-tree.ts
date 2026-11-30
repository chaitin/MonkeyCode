/**
 * [INPUT]: 依赖服务端目录摘要的 parent_id、node_type 与 position。
 * [OUTPUT]: 提供完整目录组树、保留祖先的筛选、批量选择共用的名称比较键和路径查找。
 * [POS]: 知识库目录纯数据层；跨页先汇总再组树，异常父节点降为根节点，避免隐藏资料或循环。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { KnowledgeDocumentStatus, KnowledgeDocumentSummary } from '@monkeyai/protocol'

export type KnowledgeTreeNode = KnowledgeDocumentSummary & { children: KnowledgeTreeNode[] }

export function buildKnowledgeTree(items: KnowledgeDocumentSummary[]): KnowledgeTreeNode[] {
  const nodes = new Map(items.map(item => [item.id, { ...item, children: [] } as KnowledgeTreeNode]))
  const roots: KnowledgeTreeNode[] = []
  for (const node of nodes.values()) {
    let parent = node.parent_id ? nodes.get(node.parent_id) : undefined
    const seen = new Set([node.id])
    for (let ancestor = parent; ancestor; ancestor = ancestor.parent_id ? nodes.get(ancestor.parent_id) : undefined) {
      if (seen.has(ancestor.id)) { parent = undefined; break }
      seen.add(ancestor.id)
    }
    if (parent?.node_type === 'folder') parent.children.push(node)
    else roots.push(node)
  }
  const sort = (siblings: KnowledgeTreeNode[]) => {
    siblings.sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    for (const node of siblings) sort(node.children)
  }
  sort(roots)
  return roots
}

/** 仅规范化比较值，目录名称和文件名保留服务端原文。 */
export function knowledgeSearchText(value: string): string {
  return value.normalize('NFC').toLowerCase()
}

export function filterKnowledgeTree(nodes: KnowledgeTreeNode[], query: string, status: KnowledgeDocumentStatus | ''): KnowledgeTreeNode[] {
  const text = knowledgeSearchText(query.trim())
  if (!text && !status) return nodes
  return nodes.flatMap(node => {
    const matched = knowledgeSearchText([node.title, node.file_name].join(' ')).includes(text)
    const children = filterKnowledgeTree(node.children, node.node_type === 'folder' && matched ? '' : text, status)
    const visible = matched && (!status || (node.node_type !== 'folder' && node.status === status))
    return visible || children.length ? [{ ...node, children }] : []
  })
}

export function knowledgeNodePath(nodes: KnowledgeTreeNode[], id: string): KnowledgeTreeNode[] {
  for (const node of nodes) {
    if (node.id === id) return [node]
    const path = knowledgeNodePath(node.children, id)
    if (path.length) return [node, ...path]
  }
  return []
}
