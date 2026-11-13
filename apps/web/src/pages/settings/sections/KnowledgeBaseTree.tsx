/**
 * [INPUT]: 依赖完整或保留祖先的目录树、当前选择与页面导航回调。
 * [OUTPUT]: 提供可展开目录、选中反馈和方向键导航，更新目录时保留折叠状态，新选择展开祖先并滚到可见位置。
 * [POS]: 知识库详情左栏；只读取摘要，不读取正文或发起写入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, File01Icon, Folder01Icon } from '@hugeicons/core-free-icons'
import { knowledgeNodePath, type KnowledgeTreeNode } from '@/features/settings/knowledge-tree'

export function KnowledgeBaseTree({ nodes, selectedId, filtered, onSelect }: {
  nodes: KnowledgeTreeNode[]; selectedId: string | null; filtered: boolean; onSelect(id: string): void
}) {
  const { t } = useTranslation()
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [focused, setFocused] = useState<string | null>(null)
  const tree = useRef<HTMLDivElement>(null)
  const previousSelection = useRef<string | null>(null), pendingReveal = useRef<string | null>(null)
  useEffect(() => {
    if (previousSelection.current === selectedId) return
    previousSelection.current = selectedId
    pendingReveal.current = selectedId
    if (!selectedId) return
    const parents = knowledgeNodePath(nodes, selectedId).slice(0, -1)
    setCollapsed(current => {
      if (!parents.some(node => current.has(node.id))) return current
      const next = new Set(current); parents.forEach(node => next.delete(node.id)); return next
    })
  }, [selectedId, nodes])
  useEffect(() => {
    if (!pendingReveal.current) return
    const button = Array.from(tree.current?.querySelectorAll<HTMLButtonElement>('[data-node-id]') ?? []).find(item => item.dataset.nodeId === pendingReveal.current)
    if (button) { button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); pendingReveal.current = null }
  }, [selectedId, nodes, collapsed])
  const rows: { node: KnowledgeTreeNode; level: number; parent?: string; index: number; size: number }[] = []
  function flatten(items: KnowledgeTreeNode[], level: number, parent?: string) {
    items.forEach((node, index) => {
      rows.push({ node, level, parent, index, size: items.length })
      if (filtered || !collapsed.has(node.id)) flatten(node.children, level + 1, node.id)
    })
  }
  flatten(nodes, 1)
  const tabId = rows.find(row => row.node.id === focused)?.node.id ?? rows.find(row => row.node.id === selectedId)?.node.id ?? rows[0]?.node.id
  function focus(id?: string) {
    if (!id) return
    setFocused(id)
    Array.from(tree.current?.querySelectorAll<HTMLButtonElement>('[data-node-id]') ?? []).find(button => button.dataset.nodeId === id)?.focus()
  }
  function toggle(id: string) {
    setCollapsed(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next })
  }
  return <div ref={tree} className="knowledge-tree" role="tree" aria-label={t('settings.knowledgeBases.directory')}>
    {rows.map(({ node, level, parent, index, size }, rowIndex) => {
      const folder = node.node_type === 'folder', expanded = filtered || !collapsed.has(node.id)
      return <button type="button" key={node.id} role="treeitem" className="knowledge-tree-node" data-node-id={node.id}
        aria-level={level} aria-posinset={index + 1} aria-setsize={size} aria-expanded={folder ? expanded : undefined} aria-selected={node.id === selectedId}
        tabIndex={node.id === tabId ? 0 : -1} style={{ paddingLeft: 10 + (level - 1) * 16 }} title={node.title}
        onFocus={() => setFocused(node.id)} onClick={() => { onSelect(node.id); if (folder && !filtered) toggle(node.id) }}
        onKeyDown={event => {
          if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          if (event.key === 'ArrowDown') focus(rows[rowIndex + 1]?.node.id)
          if (event.key === 'ArrowUp') focus(rows[rowIndex - 1]?.node.id)
          if (event.key === 'Home') focus(rows[0]?.node.id)
          if (event.key === 'End') focus(rows.at(-1)?.node.id)
          if (event.key === 'ArrowRight' && folder) { if (!expanded) toggle(node.id); else focus(node.children[0]?.id) }
          if (event.key === 'ArrowLeft') { if (folder && expanded && !filtered) toggle(node.id); else focus(parent) }
        }}>
        <span className="knowledge-tree-chevron" data-expanded={expanded} aria-hidden="true">{folder && <HugeiconsIcon icon={ArrowRight01Icon} size={12} />}</span>
        <HugeiconsIcon icon={folder ? Folder01Icon : File01Icon} size={16} strokeWidth={1.6} aria-hidden="true" />
        <span className="knowledge-tree-name">{node.title}</span>
        {folder ? <span className="knowledge-tree-count">{node.children.length}</span> : <span className="knowledge-tree-status" data-status={node.status} title={t('settings.knowledgeBases.' + node.status)}><span className="sr-only">{t('settings.knowledgeBases.' + node.status)}</span></span>}
      </button>
    })}
  </div>
}
