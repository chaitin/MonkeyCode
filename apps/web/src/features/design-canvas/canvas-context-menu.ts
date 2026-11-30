/**
 * [INPUT]: 读取选中节点数量、文件来源与桌面宿主平台。
 * [OUTPUT]: 提供菜单操作、可定位的文件和平台文件管理器的词条键。
 * [POS]: 画布右键菜单按平台和节点能力决定可用操作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { HostPlatform } from '@monkeyai/host-bridge'
import type { CanvasNode } from '@monkeyai/protocol'

export type CanvasContextAction = 'copy' | 'rename' | 'reveal' | 'delete'

export function canvasContextActions(selectionCount: number): CanvasContextAction[] {
  return selectionCount === 1 ? ['copy', 'rename', 'reveal', 'delete'] : ['copy', 'delete']
}

export function canvasNodeFile(node: CanvasNode): string | undefined {
  if (node.type === 'html') return node.entry
  if (node.type === 'image' || node.type === 'video' || node.type === 'audio') return node.source || undefined
  return undefined
}

export function revealContainerLabelKey(platform: HostPlatform): string {
  if (platform === 'darwin') return 'canvasItem.finder'
  if (platform === 'win32') return 'canvasItem.explorer'
  return 'canvasItem.fileManager'
}
