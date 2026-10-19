import { useEffect, useRef, useState } from 'react'
import type { CanvasDocument, CanvasNode } from '@monkeyai/protocol'
import { nodeBounds, type Point } from './navigation-geometry'

function hasResult(node: CanvasNode): boolean {
  if (node.type === 'group') return true
  if (node.type === 'text') return Boolean(node.content.trim())
  if (node.type === 'image' || node.type === 'video') return !node.empty && Boolean(node.source)
  if (node.type === 'media-project') return node.durationMs > 0
  return false
}

function outsideView(target: CanvasNode, activeGroupId: string | undefined, offset: Point, scale: number, size: { width: number; height: number }): boolean {
  const rect = nodeBounds(target)
  const left = offset.x + rect.x * scale, top = offset.y + rect.y * scale
  const width = rect.width * scale, height = rect.height * scale
  const visibleWidth = Math.max(0, Math.min(left + width, size.width - 16) - Math.max(left, 16))
  const visibleHeight = Math.max(0, Math.min(top + height, size.height - 72) - Math.max(top, 64))
  return target.groupId !== activeGroupId || visibleWidth < Math.min(width, 160) || visibleHeight < Math.min(height, 120) || Math.max(width, height) < 64
}

export function CanvasRecentResults({ document, activeGroupId, offset, scale, size, onLocate, followTextResults = false, onReveal }: {
  document?: CanvasDocument
  activeGroupId?: string
  offset: Point
  scale: number
  size: { width: number; height: number }
  onLocate(nodeId: string): void
  followTextResults?: boolean
  onReveal?(nodeId: string): void
}) {
  const reveal = useRef(onReveal)
  reveal.current = onReveal
  const previous = useRef<{ id: string; nodes: Map<string, CanvasNode> } | undefined>(undefined)
  const [recent, setRecent] = useState<string[]>([])
  useEffect(() => {
    if (!document) { previous.current = undefined; setRecent([]); return }
    const last = previous.current
    const nodes = new Map(document.nodes.map(node => [node.id, node]))
    previous.current = { id: document.id, nodes }
    if (!last || last.id !== document.id) { setRecent([]); return }
    const added = document.nodes.filter(node => !last.nodes.has(node.id)).map(node => node.id)
    if (added.length || last.nodes.size !== nodes.size) setRecent(current => [...new Set([...current.filter(id => nodes.has(id)), ...added])])
    if (!followTextResults || size.width < 64 || size.height < 64) return
    const result = [...document.nodes].reverse().find(node => {
      const before = last.nodes.get(node.id)
      return node.type === 'text' && !node.hidden && hasResult(node) && (!before || !hasResult(before) || before.groupId !== node.groupId)
    })
    const target = result?.groupId && result.groupId !== activeGroupId ? nodes.get(result.groupId) : result
    if (target && !target.hidden && outsideView(target, activeGroupId, offset, scale, size)) reveal.current?.(target.id)
  }, [document, followTextResults, activeGroupId, offset, scale, size])
  if (!document || size.width < 64 || size.height < 64) return null
  const byId = new Map(document.nodes.map(node => [node.id, node]))
  const targets = new Map<string, CanvasNode>()
  for (const id of recent) {
    const node = byId.get(id)
    if (!node || node.id === activeGroupId || node.hidden || !hasResult(node)) continue
    const target = node.groupId && node.groupId !== activeGroupId ? byId.get(node.groupId) : node
    if (!target || target.hidden) continue
    if (outsideView(target, activeGroupId, offset, scale, size)) targets.set(target.id, target)
  }
  const target = [...targets.values()].at(-1)
  if (!target) return null
  return <div className="design-canvas-recent-results" role="status" onPointerDown={event => event.stopPropagation()}>
    <span>有 {targets.size} 处新增结果在当前视野外</span>
    <button type="button" onClick={() => onLocate(target.id)}>定位新增结果</button>
    <button type="button" aria-label="关闭新增结果提示" onClick={() => setRecent([])}>关闭</button>
  </div>
}
