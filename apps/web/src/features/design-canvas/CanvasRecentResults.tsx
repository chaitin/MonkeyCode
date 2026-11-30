/**
 * [INPUT]: 当前层级和视口、画布结果、桌面词表与显式定位回调。
 * [OUTPUT]: 按目的地合并视野外的新增结果，按界面语言提示数量和下一项。
 * [POS]: 画布结果导航；用户标题按原文显示，切换语言保持队列和视口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useEffect, useRef, useState } from 'react'
import { isProductionRecord, type CanvasDocument, type CanvasNode } from '@monkeyai/protocol'
import { nodeBounds, type Point } from './navigation-geometry'

function hasResult(node: CanvasNode): boolean {
  if (isProductionRecord(node)) return false
  if (node.type === 'group') return true
  if (node.type === 'text') return Boolean(node.content.trim())
  if (node.type === 'image' || node.type === 'video') return !node.empty && Boolean(node.source)
  if (node.type === 'media-project') return node.durationMs > 0
  return false
}

function outsideView(target: CanvasNode, activeGroupId: string | undefined, offset: Point, scale: number, size: { width: number; height: number }): boolean {
  if ((target.groupId ?? undefined) !== activeGroupId) return true
  if (target.type === 'group' && activeGroupId && target.id !== activeGroupId) return true
  const rect = nodeBounds(target)
  const left = offset.x + rect.x * scale, top = offset.y + rect.y * scale
  const width = rect.width * scale, height = rect.height * scale
  const visibleWidth = Math.max(0, Math.min(left + width, size.width - 16) - Math.max(left, 16))
  const visibleHeight = Math.max(0, Math.min(top + height, size.height - 72) - Math.max(top, 64))
  return visibleWidth < Math.min(width, 160) || visibleHeight < Math.min(height, 120) || Math.max(width, height) < 64
}

function destinationKey(node: CanvasNode, activeGroupId?: string): string {
  if (node.type === 'group') return `group:${node.id}`
  if (node.groupId && node.groupId !== activeGroupId) return `group:${node.groupId}`
  return `node:${node.id}`
}

function destinationName(locate: CanvasNode, view: CanvasNode, t: (key: string) => string): string {
  if (view.type === 'group') return view.title?.trim() || t('canvasResults.unnamedGroup')
  if ('title' in locate && locate.title?.trim()) return locate.title.trim()
  if (locate.type === 'text') return locate.textRole === 'storyboard' ? t('canvasResults.storyboard') : t('canvasResults.manuscript')
  if (locate.type === 'image') return t('canvasResults.image')
  if (locate.type === 'video') return t('canvasResults.video')
  if (locate.type === 'media-project') return t(locate.projectKind === 'audio' ? 'mediaExport.audioProject' : 'mediaExport.videoProject')
  return t('canvasResults.result')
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
  const { t } = useTranslation()
  const reveal = useRef(onReveal)
  reveal.current = onReveal
  const previous = useRef<{ id: string; nodes: Map<string, CanvasNode> } | undefined>(undefined)
  const consumed = useRef(new Set<string>())
  const [queue, setQueue] = useState<string[]>([])
  useEffect(() => {
    if (!document) { previous.current = undefined; consumed.current.clear(); setQueue([]); return }
    const last = previous.current
    const nodes = new Map(document.nodes.map(node => [node.id, node]))
    previous.current = { id: document.id, nodes }
    if (!last || last.id !== document.id) { consumed.current.clear(); setQueue([]); return }
    const qualified = document.nodes.filter(node => {
      if (node.hidden || !hasResult(node)) return false
      const before = last.nodes.get(node.id)
      return !before || !hasResult(before) || before.groupId !== node.groupId
    }).map(node => node.id)
    setQueue(current => {
      const live = current.filter(id => {
        const node = nodes.get(id)
        return Boolean(node && !node.hidden && hasResult(node) && !consumed.current.has(id))
      })
      for (const id of qualified) if (!consumed.current.has(id) && !live.includes(id)) live.push(id)
      return live.length === current.length && live.every((id, index) => id === current[index]) ? current : live
    })
    if (!followTextResults || size.width < 64 || size.height < 64) return
    const result = [...document.nodes].reverse().find(node => {
      const before = last.nodes.get(node.id)
      return node.type === 'text' && !node.hidden && hasResult(node) && (!before || !hasResult(before) || before.groupId !== node.groupId)
    })
    if (!result) return
    if ((result.groupId ?? undefined) === activeGroupId) {
      if (outsideView(result, activeGroupId, offset, scale, size)) reveal.current?.(result.id)
      return
    }
    if (activeGroupId) return
    const group = result.groupId ? nodes.get(result.groupId) : undefined
    if (group && !group.hidden && outsideView(group, activeGroupId, offset, scale, size)) reveal.current?.(group.id)
  }, [document, followTextResults, activeGroupId, offset, scale, size])
  if (!document || size.width < 64 || size.height < 64) return null
  const byId = new Map(document.nodes.map(node => [node.id, node]))
  const batches = new Map<string, { ids: string[]; locate: CanvasNode; view: CanvasNode }>()
  const order: string[] = []
  for (const id of queue) {
    const node = byId.get(id)
    if (!node || node.id === activeGroupId || node.hidden || !hasResult(node)) continue
    const key = destinationKey(node, activeGroupId)
    const view = node.groupId && node.groupId !== activeGroupId ? byId.get(node.groupId) ?? node : node
    const batch = batches.get(key)
    if (!batch) {
      order.push(key)
      batches.set(key, { ids: [id], locate: node.type === 'group' ? view : node, view })
    } else {
      batch.ids.push(id)
      if (node.type !== 'group') batch.locate = node
      if (view.type === 'group') batch.view = view
    }
  }
  const pending = order.flatMap(key => {
    const batch = batches.get(key)
    return batch && outsideView(batch.view, activeGroupId, offset, scale, size) ? [batch] : []
  })
  const next = pending.at(-1)
  if (!next) return null
  const name = destinationName(next.locate, next.view, t)
  const consume = (ids: string[]) => {
    for (const id of ids) consumed.current.add(id)
    setQueue(current => current.filter(id => !consumed.current.has(id)))
  }
  return <div className="design-canvas-recent-results" role="status" onPointerDown={event => event.stopPropagation()}>
    <span>{t('canvasResults.offscreen', { count: pending.length })}</span>
    <button type="button" aria-label={t('canvasResults.locate')} title={name} onClick={() => { consume(next.ids); onLocate(next.locate.id) }}>{t('canvasResults.next')}<bdi dir="auto">{name}</bdi></button>
    <button type="button" aria-label={t('canvasResults.dismiss')} onClick={() => consume(queue)}>{t('common.close')}</button>
  </div>
}
