/**
 * [INPUT]: 依赖快捷键目录、界面偏好、宿主按键转发及宿主桥的按键匹配与显示能力。
 * [OUTPUT]: 提供平台判定、当前绑定订阅、全局按键监听和组合键显示转换。
 * [POS]: 页面与原生视图共用的全局按键接入层；弹窗、菜单和已消费的事件阻止工作台动作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo } from 'react'
import { comboKeys, comboMatches } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { usePrefs } from '@/shared/prefs/store'
import { resolveHotkeys, type HotkeyId } from './registry'

// 全局快捷键的唯一实现：所有动作都经这里注册，按键写法和匹配规则见 @monkeyai/host-bridge 的 hotkeys。
// 组件不再自己监听 window 的 keydown——那样每处的失效条件都不一样，用户看到的就是"有时候灵有时候不灵"。

export const isMac = host.platform === 'darwin' || (host.platform === 'web' && /Mac/.test(navigator.platform))

/** 原生视图（内嵌浏览器、HTML 预览）里按下的快捷键由宿主转发回来，不走 window 的键盘事件 */
const forwarded = new Map<string, Set<() => void>>()
let unsubscribe: (() => void) | null = null

function listenForwarded(combo: string, handler: () => void): () => void {
  const handlers = forwarded.get(combo) ?? new Set()
  handlers.add(handler)
  forwarded.set(combo, handlers)
  // 旧版本宿主没有这个方法：页面自己的监听照常工作，只是原生视图里的按键传不回来
  if (typeof host.onHotkey === 'function') {
    unsubscribe ??= host.onHotkey((incoming) => {
      if (suppressed()) return
      for (const fire of forwarded.get(incoming) ?? []) fire()
    })
  }
  return () => {
    handlers.delete(handler)
    if (!handlers.size) forwarded.delete(combo)
    if (forwarded.size || !unsubscribe) return
    unsubscribe()
    unsubscribe = null
  }
}

/** 弹窗或菜单打开时，不触发背后工作台的快捷键 */
function suppressed(): boolean {
  return Boolean(document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]'))
}

/** 当前生效的按键：默认值加上用户在设置页里改过的那些 */
export function useHotkeyBindings(): Record<HotkeyId, string> {
  const overrides = usePrefs((s) => s.shortcuts)
  return useMemo(() => resolveHotkeys(overrides), [overrides])
}

export function useHotkeyBinding(id: HotkeyId): string {
  return useHotkeyBindings()[id]
}

/** 注册一个全局快捷键。`enabled` 为 false 或这个动作空着没有键时不监听，按键留给别人 */
export function useHotkey(id: HotkeyId, handler: () => void, enabled = true): void {
  const combo = useHotkeyBinding(id)
  useEffect(() => {
    if (!enabled || !combo) return
    const onKeyDown = (event: KeyboardEvent) => {
      // 输入法组合期间的按键属于候选窗口；defaultPrevented 表示已经有人处理过（终端、编辑器）
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (!comboMatches(event, combo, isMac) || suppressed()) return
      event.preventDefault()
      handler()
    }
    window.addEventListener('keydown', onKeyDown)
    const stopForwarding = listenForwarded(combo, handler)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      stopForwarding()
    }
  }, [combo, handler, enabled])
}

/** 把 'mod+shift+b' 拆成显示用的按键数组：macOS 是 ['⌘','⇧','B']，其他平台是 ['Ctrl','Shift','B']；空着的动作没有键 */
export function shortcutKeys(combo: string): string[] {
  return combo ? comboKeys(combo, isMac) : []
}
