/**
 * [INPUT]: 依赖宿主桥的组合键规范化能力及用户保存的快捷键覆盖项。
 * [OUTPUT]: 提供全局动作清单、默认绑定、覆盖项解析、冲突校验与宿主转发清单。
 * [POS]: 全局快捷键的唯一动作目录；设置页与运行时监听共用，不注册上下文固定按键。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { normalizeCombo } from '@monkeyai/host-bridge'

// 全局快捷键的唯一清单：这里加一条，设置页的列表、宿主转发和冲突检测都跟着走。
// 只放工作台层面的可配置动作，注册处决定可用条件；终端复制粘贴、编辑菜单等固定按键由各自组件响应。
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
