/**
 * [INPUT]: 读取图像节点的合成键、节点 ID 与源文件路径。
 * [OUTPUT]: 辨认当前和早期画布中的合成结果，供预览和创建通知共用。
 * [POS]: 早期执行端用结果节点的 UUID 命名合成文件，导入图片另取文件 UUID。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { CanvasNode } from '@monkeyai/protocol'

export function isCompositeImage(node: CanvasNode): boolean {
  if (node.type !== 'image') return false
  if (node.compositeKey) return true
  if (!/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(node.id)) return false
  return node.source === `assets/images/${node.id}.png` || node.source === `assets/images/${node.id}.jpg`
}
