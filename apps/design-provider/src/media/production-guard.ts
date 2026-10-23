import type { CanvasDocument } from '@monkeyai/protocol'

export class MediaTargetError extends Error {
  readonly targetReason: 'target_not_found' | 'target_type_mismatch' | 'target_locked'

  constructor(targetReason: MediaTargetError['targetReason']) {
    super(targetReason === 'target_locked' ? 'canvas_generation_target_locked' : 'canvas_generation_target_changed')
    this.targetReason = targetReason
  }
}

/** 制作归属不限制媒体工具；只保护实际写入目标及其所属组。 */
export function assertMediaTarget(document: CanvasDocument, nodeId: string, kind: 'image' | 'video') {
  const node = document.nodes.find(node => node.id === nodeId)
  if (!node) throw new MediaTargetError('target_not_found')
  if (node.type !== kind) throw new MediaTargetError('target_type_mismatch')
  if (node.locked || document.nodes.some(group => group.id === node.groupId && group.locked)) throw new MediaTargetError('target_locked')
}
