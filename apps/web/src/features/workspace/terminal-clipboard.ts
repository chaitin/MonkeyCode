/**
 * [INPUT]: 依赖宿主平台类型、键盘事件信息和终端选区状态。
 * [OUTPUT]: 提供terminalShortcut、terminalShortcutLabel 与 TerminalClipboardAction。
 * [POS]: workspace 终端剪贴板规则；TerminalPane 的键盘和菜单共用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { HostPlatform } from '@monkeyai/host-bridge'

export type TerminalClipboardAction = 'copy' | 'paste' | 'selectAll'

interface KeyLike {
  type: string
  key: string
  code: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/** 按物理键位识别字母，切换到非拉丁键盘布局时 Cmd+C 依旧是复制；没有 code 时退回 key */
function letter(event: KeyLike): string {
  if (/^Key[A-Z]$/.test(event.code)) return event.code.slice(3).toLowerCase()
  return event.key.length === 1 ? event.key.toLowerCase() : ''
}

/**
 * 终端里的剪贴板快捷键。macOS 沿用 Cmd+C / Cmd+V；其他平台的 Ctrl+C 要留给 shell 发中断，
 * 复制、粘贴、全选走 Ctrl+Shift+C / V / A；Windows 另按 Windows Terminal 的习惯，有选区时
 * Ctrl+C 复制、Ctrl+V 粘贴。返回 null 表示交给 xterm 自己处理。
 */
export function terminalShortcut(event: KeyLike, platform: HostPlatform, hasSelection: boolean): TerminalClipboardAction | null {
  if (event.type !== 'keydown' || event.altKey) return null
  const key = letter(event)
  if (platform === 'darwin') {
    if (!event.metaKey || event.ctrlKey || event.shiftKey) return null
    return key === 'c' ? 'copy' : key === 'v' ? 'paste' : null
  }
  if (!event.ctrlKey || event.metaKey) return null
  if (event.shiftKey) return key === 'c' ? 'copy' : key === 'v' ? 'paste' : key === 'a' ? 'selectAll' : null
  if (platform !== 'win32') return null
  if (key === 'c') return hasSelection ? 'copy' : null
  return key === 'v' ? 'paste' : null
}

/** 右键菜单里显示的快捷键 */
export function terminalShortcutLabel(action: TerminalClipboardAction, platform: HostPlatform): string {
  const key = { copy: 'C', paste: 'V', selectAll: 'A' }[action]
  if (platform === 'darwin') return '⌘' + key
  if (platform === 'win32' && action !== 'selectAll') return 'Ctrl+' + key
  return 'Ctrl+Shift+' + key
}
