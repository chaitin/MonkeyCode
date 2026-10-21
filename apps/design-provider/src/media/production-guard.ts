import type { CanvasDocument } from '@monkeyai/protocol'

/** 制作归属不限制媒体工具；只保护实际写入目标及其所属组。 */
export function assertMediaTarget(document: CanvasDocument, nodeId: string, kind: 'image' | 'video') {
  const node = document.nodes.find(node => node.id === nodeId)
  if (!node || node.type !== kind) throw new Error('canvas_generation_target_changed')
  if (node.locked || document.nodes.some(group => group.id === node.groupId && group.locked)) throw new Error('canvas_generation_target_locked')
}
