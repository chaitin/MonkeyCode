/**
 * [INPUT]: 读取画布节点、保存的来源正文与视口几何。
 * [OUTPUT]: 提供纯文本节点的总览缩放和来源变化判断。
 * [POS]: 文稿的纯计算层，文稿角色的显示名称由白板读取词表。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { CanvasNode, TextCanvasNode } from '@monkeyai/protocol'
import { bounds, centerRect, type Point, type Rect, type ViewportInsets } from './navigation-geometry.ts'

/** 文稿总览保持可读字号，避免把少量文字放大到填满视口。 */
export function fitTextOverview(nodes: CanvasNode[], rects: Rect[], size: { width: number; height: number }, insets: ViewportInsets, view: { offset: Point; scale: number }): { offset: Point; scale: number } {
  const visible = nodes.filter(node => !node.hidden)
  if (!visible.length || !visible.every(node => node.type === 'text')) return view
  const maximum = Math.min(4, ...visible.map(node => node.type === 'text' ? 14 / node.fontSize : 4))
  if (view.scale <= maximum) return view
  const scale = Math.max(0.01, maximum)
  return { scale, offset: centerRect(bounds(rects), size, scale, insets) }
}

export function textSourceChanged(node: TextCanvasNode, nodes: CanvasNode[]): boolean {
  if (!node.sourceNodeId || node.sourceContent === undefined) return false
  const source = nodes.find(item => item.id === node.sourceNodeId)
  return !source || source.type !== 'text' || source.content !== node.sourceContent
}
