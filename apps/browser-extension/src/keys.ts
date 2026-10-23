/**
 * [INPUT]: 依赖浏览器错误契约；宿主传入平台键位。
 * [OUTPUT]: 导出 browserKey，将字符、功能键和组合键转换为 CDP 按键与平台编辑命令。
 * [POS]: 页面执行器的键位转换；仅生成页面输入，不调用系统键盘。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { BrowserControlError } from '@monkeyai/protocol/browser'

const NAMED: Record<string, number> = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34, Insert: 45 }

// -- 修饰键改变编辑动作；macOS 的 CDP 输入需要显式传入原生编辑命令。 --
function editingCommand(key: string, modifiers: number, mac: boolean): string | undefined {
  const shift = Boolean(modifiers & 8), base = modifiers & ~8, lower = key.toLowerCase()
  if (base === (mac ? 4 : 2)) {
    const shortcut = ({ a: 'selectAll', c: 'copy', x: 'cut', v: shift ? 'pasteAndMatchStyle' : 'paste', z: shift ? 'redo' : 'undo', y: 'redo' } as Record<string, string>)[lower]
    if (shortcut) return shortcut
  }
  if (key === 'Backspace' || key === 'Delete') {
    if (!base) return !mac && shift && key === 'Delete' ? 'cut' : key === 'Backspace' ? 'deleteBackward' : 'deleteForward'
    if (base === (mac ? 1 : 2)) return key === 'Backspace' ? 'deleteWordBackward' : 'deleteWordForward'
    if (mac && base === 4) return key === 'Backspace' ? 'deleteToBeginningOfLine' : 'deleteToEndOfLine'
  }
  if (!mac && key === 'Insert') return base === 2 && !shift ? 'copy' : !base && shift ? 'paste' : undefined
  const movement = mac && base === 4 ? ({ ArrowLeft: 'moveToBeginningOfLine', ArrowRight: 'moveToEndOfLine', ArrowUp: 'moveToBeginningOfDocument', ArrowDown: 'moveToEndOfDocument' } as Record<string, string>)[key]
    : base === (mac ? 1 : 2) ? ({ ArrowLeft: 'moveWordLeft', ArrowRight: 'moveWordRight' } as Record<string, string>)[key] : undefined
  return movement ? movement + (shift ? 'AndModifySelection' : '') : undefined
}

export function browserKey(requested: string, mac: boolean) {
  let key = requested === 'SelectAll' ? 'Mod+a' : requested, modifiers = 0
  const bits: Record<string, number> = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Command: 4, Cmd: 4, Shift: 8, Mod: mac ? 4 : 2, ControlOrMeta: mac ? 4 : 2 }
  for (let match; (match = /^(Alt|Control|Ctrl|Meta|Command|Cmd|Shift|Mod|ControlOrMeta)\+/.exec(key));) {
    modifiers |= bits[match[1]]
    key = key.slice(match[0].length)
  }
  if (key === 'Space' || key === 'Spacebar') key = ' '
  if (key === 'Esc') key = 'Escape'
  const character = Array.from(key).length === 1
  const functionKey = /^F([1-9]|1\d|2[0-4])$/.exec(key)
  if (!character && !Object.hasOwn(NAMED, key) && !functionKey) throw new BrowserControlError('invalid_browser_arguments')
  if (character && modifiers & 8) key = key.toUpperCase()
  const windowsVirtualKeyCode = NAMED[key] ?? (functionKey ? 111 + Number(functionKey[1]) : /^[a-z0-9 ]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0)
  const code = key === ' ' ? 'Space' : /^[a-z]$/i.test(key) ? 'Key' + key.toUpperCase() : /^[0-9]$/.test(key) ? 'Digit' + key : character ? '' : key
  const command = editingCommand(key, modifiers, mac)
  const text = !(modifiers & 7) ? key === 'Enter' ? '\r' : character ? key : undefined : undefined
  return { key, code, windowsVirtualKeyCode, modifiers, ...(command ? { commands: [command] } : {}), ...(text ? { text } : {}) }
}
