/**
 * [INPUT]: 依赖完整或保留祖先的目录树、当前选择与页面导航、批量选择和拖放回调。
 * [OUTPUT]: 提供可展开目录、复选框、拖放反馈和随书写方向的层级导航，更新目录时保留折叠状态，新选择或移动后展开祖先并滚到可见位置。
 * [POS]: 知识库详情左栏；只读取摘要，不读取正文或发起写入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { KNOWLEDGE_BATCH_LIMIT } from '@monkeyai/protocol'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, File01Icon, Folder01Icon } from '@hugeicons/core-free-icons'
import type { KnowledgeDropPosition } from '@/features/settings/knowledge-operations'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { knowledgeNodePath, type KnowledgeTreeNode } from '@/features/settings/knowledge-tree'

export function KnowledgeBaseTree({ nodes, selectedId, filtered, onSelect, selection, drag }: {
  nodes: KnowledgeTreeNode[]; selectedId: string | null; filtered: boolean; onSelect(id: string): void
  selection?: { ids: Set<string>; disabled: boolean; toggle(id: string): void }
  drag?: { id: string | null; target: { id: string | null; position: KnowledgeDropPosition } | null; start(id: string): void; end(): void; over(id: string | null, position: KnowledgeDropPosition): boolean; drop(id: string | null, position: KnowledgeDropPosition): void }
}) {
  const { t, i18n } = useTranslation()
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [focused, setFocused] = useState<string | null>(null)
  const tree = useRef<HTMLDivElement>(null)
  const previousSelection = useRef<string | null>(null), pendingReveal = useRef<string | null>(null)
  useEffect(() => {
    const parents = selectedId ? knowledgeNodePath(nodes, selectedId).slice(0, -1) : []
    const selectionPath = [selectedId, ...parents.map(node => node.id)].join('/')
    if (previousSelection.current === selectionPath) return
    previousSelection.current = selectionPath
    pendingReveal.current = selectedId
    if (!selectedId) return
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
  return <div ref={tree} className="knowledge-tree" role="tree" aria-multiselectable={selection ? true : undefined} aria-label={t('settings.knowledgeBases.directory')}>
    {rows.map(({ node, level, parent, index, size }, rowIndex) => {
      const folder = node.node_type === 'folder', expanded = filtered || !collapsed.has(node.id)
      const dropPosition = (event: React.DragEvent) => {
        const rect = event.currentTarget.getBoundingClientRect()
        const fraction = (event.clientY - rect.top) / rect.height
        return folder && fraction > .25 && fraction < .75 ? 'inside' : fraction < .5 ? 'before' : 'after'
      }
      return <div key={node.id} className="knowledge-tree-row" role="none">
        {selection && <Checkbox aria-label={t('settings.knowledgeBases.selectNode', { name: node.title })} checked={selection.ids.has(node.id)} disabled={selection.disabled || (selection.ids.size >= KNOWLEDGE_BATCH_LIMIT && !selection.ids.has(node.id))} onCheckedChange={() => selection.toggle(node.id)} />}
        <button type="button" role="treeitem" className="knowledge-tree-node" data-node-id={node.id}
        aria-level={level} aria-posinset={index + 1} aria-setsize={size} aria-expanded={folder ? expanded : undefined} aria-selected={selection ? selection.ids.has(node.id) : node.id === selectedId} aria-current={node.id === selectedId ? 'page' : undefined}
        tabIndex={node.id === tabId ? 0 : -1} style={{ paddingInlineStart: 10 + (level - 1) * 16 }} title={node.title}
        draggable={Boolean(drag) && !filtered && !selection}
        data-dragging={drag?.id === node.id || undefined}
        data-drop={drag?.target?.id === node.id ? drag.target.position : undefined}
        onDragStart={event => { if (!drag) return; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', node.id); drag.start(node.id) }}
        onDragEnd={() => drag?.end()}
        onDragOver={event => { if (drag?.over(node.id, dropPosition(event))) { event.preventDefault(); event.dataTransfer.dropEffect = 'move' } }}
        onDrop={event => { event.preventDefault(); drag?.drop(node.id, dropPosition(event)) }}
        onFocus={() => setFocused(node.id)} onClick={() => { onSelect(node.id); if (folder && !filtered) toggle(node.id) }}
        onKeyDown={event => {
          if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          if (event.key === 'ArrowDown') focus(rows[rowIndex + 1]?.node.id)
          if (event.key === 'ArrowUp') focus(rows[rowIndex - 1]?.node.id)
          if (event.key === 'Home') focus(rows[0]?.node.id)
          if (event.key === 'End') focus(rows.at(-1)?.node.id)
          const rtl = getComputedStyle(event.currentTarget).direction === 'rtl'
          if (event.key === (rtl ? 'ArrowLeft' : 'ArrowRight') && folder) { if (!expanded) toggle(node.id); else focus(node.children[0]?.id) }
          if (event.key === (rtl ? 'ArrowRight' : 'ArrowLeft')) { if (folder && expanded && !filtered) toggle(node.id); else focus(parent) }
        }}>
        <span className="knowledge-tree-chevron" data-expanded={expanded} aria-hidden="true">{folder && <HugeiconsIcon icon={ArrowRight01Icon} size={12} />}</span>
        <HugeiconsIcon icon={folder ? Folder01Icon : File01Icon} size={16} strokeWidth={1.6} aria-hidden="true" />
        <span className="knowledge-tree-name" dir="auto">{node.title}</span>
        {folder ? <span className="knowledge-tree-count">{node.children.length.toLocaleString(i18n.language)}</span> : <span className="knowledge-tree-status" data-status={node.status} title={t('settings.knowledgeBases.' + node.status)}><span className="sr-only">{t('settings.knowledgeBases.' + node.status)}</span></span>}
      </button></div>
    })}
  </div>
}
