import type { CanvasNode, CanvasTextRole, TextCanvasNode } from '@monkeyai/protocol'
import { bounds, centerRect, type Point, type Rect, type ViewportInsets } from './navigation-geometry.ts'

export const TEXT_ROLE_LABELS: Record<CanvasTextRole, string> = { note: '备忘白板', outline: '故事方案', script: '剧本', storyboard: '分镜', assets: '视觉设定' }

/** Keep a note at readable notebook scale rather than stretching it to fill an empty canvas. */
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
