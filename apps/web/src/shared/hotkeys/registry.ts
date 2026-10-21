import { normalizeCombo } from '@monkeyai/host-bridge'

// 全局快捷键的唯一清单：这里加一条，设置页的列表、宿主转发和冲突检测都跟着走。
// 只放"任何界面下都该生效"的动作；终端复制粘贴、编辑菜单那些由各自的组件按平台习惯处理，不可改键。
// forwarded: false 的动作焦点在内嵌浏览器、HTML/Office 预览这些原生视图里时不请宿主截下来，按键留给网页。

export const HOTKEYS = [
  { id: 'newSession', combo: 'mod+n' },
  // 网页自己也常用 ⌘K（GitHub、Linear 的命令面板，文档里插入链接），截走了网页就用不了
  { id: 'searchSessions', combo: 'mod+k', forwarded: false },
  { id: 'settings', combo: 'mod+,' },
  { id: 'toggleSidebar', combo: 'mod+b' },
  { id: 'toggleWorkspace', combo: 'mod+shift+b' },
] as const

export type HotkeyId = (typeof HOTKEYS)[number]['id']

export const DEFAULT_HOTKEYS = Object.fromEntries(HOTKEYS.map((h) => [h.id, h.combo])) as Record<HotkeyId, string>

const IDS = new Set<string>(HOTKEYS.map((h) => h.id))

export function isHotkeyId(value: unknown): value is HotkeyId {
  return typeof value === 'string' && IDS.has(value)
}

/**
 * 落盘的只是覆盖项：丢掉未知动作和写坏的组合键，再和默认值合并。新版本加的默认键可能正好是用户给别的
 * 动作设过的键，这时用户设的优先，撞上的那个动作先空着（''），等用户在设置页里给它设一个。
 */
export function resolveHotkeys(overrides: Record<string, string> | undefined): Record<HotkeyId, string> {
  const custom = new Map<HotkeyId, string>()
  for (const [id, combo] of Object.entries(overrides ?? {})) {
    const normalized = typeof combo === 'string' ? normalizeCombo(combo) : null
    if (isHotkeyId(id) && normalized) custom.set(id, normalized)
  }
  const taken = new Set(custom.values())
  const bindings = { ...DEFAULT_HOTKEYS }
  for (const { id } of HOTKEYS) bindings[id] = custom.get(id) ?? (taken.has(DEFAULT_HOTKEYS[id]) ? '' : DEFAULT_HOTKEYS[id])
  return bindings
}

/** 焦点在原生视图里时请宿主截下来、转发回页面的组合键；空着的动作和留给网页的动作都不算 */
export function forwardedCombos(bindings: Record<HotkeyId, string>): string[] {
  return HOTKEYS.filter((h) => !('forwarded' in h)).map((h) => bindings[h.id]).filter(Boolean)
}

export type BindingError = 'invalid' | 'needsModifier' | 'conflict'

/**
 * 录制结果能不能用。必须带 mod（不然会抢走正常输入），也不能和别的动作撞上——
 * 撞上了就只能拒绝：两个动作绑同一个键时，谁先注册谁生效，这种不确定性正是要避免的。
 */
export function checkBinding(id: HotkeyId, combo: string, bindings: Record<HotkeyId, string>): BindingError | null {
  const normalized = normalizeCombo(combo)
  if (!normalized) return 'invalid'
  if (!normalized.split('+').includes('mod')) return 'needsModifier'
  const taken = HOTKEYS.find((h) => h.id !== id && bindings[h.id] === normalized)
  return taken ? 'conflict' : null
}

export function conflictingHotkey(id: HotkeyId, combo: string, bindings: Record<HotkeyId, string>): HotkeyId | null {
  const normalized = normalizeCombo(combo)
  return (normalized && HOTKEYS.find((h) => h.id !== id && bindings[h.id] === normalized)?.id) || null
}
