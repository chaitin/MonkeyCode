import { normalizeCombo } from '@monkeyai/host-bridge'

// 全局快捷键的唯一清单：这里加一条，设置页的列表、宿主转发和冲突检测都跟着走。
// 只放"任何界面下都该生效"的动作；终端复制粘贴、编辑菜单那些由各自的组件按平台习惯处理，不可改键。

export const HOTKEYS = [
  { id: 'newSession', combo: 'mod+n' },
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

/** 落盘的只是覆盖项：丢掉未知动作和写坏的组合键，再和默认值合并 */
export function resolveHotkeys(overrides: Record<string, string> | undefined): Record<HotkeyId, string> {
  const bindings = { ...DEFAULT_HOTKEYS }
  for (const [id, combo] of Object.entries(overrides ?? {})) {
    const normalized = typeof combo === 'string' ? normalizeCombo(combo) : null
    if (isHotkeyId(id) && normalized) bindings[id] = normalized
  }
  return bindings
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
