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

export function revealContainerLabel(platform: HostPlatform): string {
  if (platform === 'darwin') return '在 Finder 中打开'
  if (platform === 'win32') return '在文件资源管理器中打开'
  return '在文件管理器中打开'
}
