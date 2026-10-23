/**
 * [INPUT]: 接收 DOM 或宿主键盘事件、平台标记和组合键字符串。
 * [OUTPUT]: 提供 KeyStroke、组合键规范化、物理键匹配与平台显示转换。
 * [POS]: 宿主与前端共用的纯按键协议；不依赖 DOM，也不注册事件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 快捷键的唯一表示法，renderer 和宿主共用：`mod+alt+shift+<键>`，mod 在 macOS 是 Cmd，其他平台是 Ctrl。
//
// 按键一律按**物理键位**（KeyboardEvent.code / Electron input.code）识别，不看 `key`：
// Caps Lock 开着时 key 是 'B' 而不是 'b'，切到非拉丁键盘布局时 key 又完全不是字母，
// 只有 code 在这两种情况下保持稳定。没有 code 的事件（少数宿主转发）才退回 key。

/**
 * 一次按键：DOM 的 KeyboardEvent 和 Electron 的 input 都能直接塞进来。
 * 两边的修饰键字段名不一样（metaKey / meta），这里都认，省得各调用处自己转换时漏掉一个。
 */
export interface KeyStroke {
  key?: string
  code?: string
  meta?: boolean
  metaKey?: boolean
  control?: boolean
  ctrlKey?: boolean
  alt?: boolean
  altKey?: boolean
  shift?: boolean
  shiftKey?: boolean
}

const meta = (s: KeyStroke) => Boolean(s.meta ?? s.metaKey)
const control = (s: KeyStroke) => Boolean(s.control ?? s.ctrlKey)
const alt = (s: KeyStroke) => Boolean(s.alt ?? s.altKey)
const shift = (s: KeyStroke) => Boolean(s.shift ?? s.shiftKey)

const CODE_KEYS: Record<string, string> = {
  Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", Backquote: '`',
  BracketLeft: '[', BracketRight: ']', Backslash: '\\', Minus: '-', Equal: '=',
  Space: 'space', Enter: 'enter', NumpadEnter: 'enter', Escape: 'escape', Tab: 'tab',
  Backspace: 'backspace', Delete: 'delete', Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown',
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
}

const KEY_ALIASES: Record<string, string> = {
  ' ': 'space', spacebar: 'space', esc: 'escape', del: 'delete',
  arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right',
}

const MODIFIER_CODES = /^(Meta|Control|Alt|Shift|CapsLock)(Left|Right)?$/

/** 显示用的键名；其余单字符键直接大写 */
const KEY_LABELS: Record<string, string> = {
  enter: '↵', escape: 'Esc', space: 'Space', tab: 'Tab', backspace: '⌫', delete: 'Del',
  up: '↑', down: '↓', left: '←', right: '→', pageup: 'PgUp', pagedown: 'PgDn', home: 'Home', end: 'End',
}

function strokeKey(stroke: KeyStroke): string | null {
  const code = stroke.code ?? ''
  if (MODIFIER_CODES.test(code)) return null
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase()
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6)
  if (/^F([1-9]|1[0-2])$/.test(code)) return code.toLowerCase()
  if (code in CODE_KEYS) return CODE_KEYS[code]!
  if (code) return null
  // 没有 code 的事件：退回 key，能认出来多少算多少
  const key = stroke.key
  if (!key || key === 'Dead' || key === 'Process' || key === 'Unidentified') return null
  const lower = key.toLowerCase()
  if (KEY_ALIASES[lower]) return KEY_ALIASES[lower]!
  if (key.length === 1) return lower
  return CODE_KEYS[key] ?? (/^f([1-9]|1[0-2])$/.test(lower) ? lower : null)
}

function isKeyName(key: string): boolean {
  return /^[a-z0-9]$/.test(key) || /^f([1-9]|1[0-2])$/.test(key) || Object.values(CODE_KEYS).includes(key) || /^[,.\/;'`\[\]\\\-=]$/.test(key)
}

/** 把一次按键写成组合键字符串；纯修饰键和认不出来的键返回 null */
export function strokeCombo(stroke: KeyStroke, isMac: boolean): string | null {
  const mod = isMac ? meta(stroke) : control(stroke)
  // 另一个修饰键按下时不是我们的组合：macOS 上的 Ctrl+B 要留给终端和 emacs 键位
  if (isMac ? control(stroke) : meta(stroke)) return null
  const key = strokeKey(stroke)
  if (!key) return null
  return [mod ? 'mod' : '', alt(stroke) ? 'alt' : '', shift(stroke) ? 'shift' : '', key].filter(Boolean).join('+')
}

/** 校验并归一化组合键（修饰键排序固定）；不合法返回 null */
export function normalizeCombo(combo: string): string | null {
  const parts = combo.toLowerCase().split('+').filter(Boolean)
  const key = parts.pop()
  if (!key || !isKeyName(key)) return null
  const mods = new Set(parts)
  if (mods.size !== parts.length || [...mods].some((m) => m !== 'mod' && m !== 'alt' && m !== 'shift')) return null
  return [mods.has('mod') ? 'mod' : '', mods.has('alt') ? 'alt' : '', mods.has('shift') ? 'shift' : '', key].filter(Boolean).join('+')
}

export function comboMatches(stroke: KeyStroke, combo: string, isMac: boolean): boolean {
  const normalized = normalizeCombo(combo)
  return normalized !== null && strokeCombo(stroke, isMac) === normalized
}

/** 拆成显示用的按键数组：macOS 是 ['⌘','⇧','B']，其他平台是 ['Ctrl','Shift','B'] */
export function comboKeys(combo: string, isMac: boolean): string[] {
  const parts = combo.toLowerCase().split('+').filter(Boolean)
  const key = parts.pop() ?? ''
  const label = KEY_LABELS[key] ?? key.toUpperCase()
  const mods = isMac
    ? [parts.includes('mod') && '⌘', parts.includes('alt') && '⌥', parts.includes('shift') && '⇧']
    : [parts.includes('mod') && 'Ctrl', parts.includes('alt') && 'Alt', parts.includes('shift') && 'Shift']
  return [...mods.filter((m): m is string => Boolean(m)), label]
}
