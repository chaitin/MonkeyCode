import { useEffect } from 'react'
import { host } from '@/services/host'

// 组合键写法：'mod+n'、'mod+shift+b'、'mod+,'。mod 在 macOS 是 Cmd，其他平台是 Ctrl。
const isMac = host.platform === 'darwin' || (host.platform === 'web' && /Mac/.test(navigator.platform))

export function useHotkey(combo: string, handler: () => void): void {
  useEffect(() => {
    const parts = combo.toLowerCase().split('+')
    const key = parts[parts.length - 1]
    const needMod = parts.includes('mod')
    const needShift = parts.includes('shift')
    const needAlt = parts.includes('alt')

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      const mod = isMac ? event.metaKey : event.ctrlKey
      if (needMod !== mod || needShift !== event.shiftKey || needAlt !== event.altKey) return
      if (event.key.toLowerCase() !== key) return
      // 弹窗或菜单打开时，不触发背后工作台的导航快捷键。
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      event.preventDefault()
      handler()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [combo, handler])
}

const KEY_LABELS: Record<string, string> = { ',': ',', enter: '↵', escape: 'Esc' }

/** 把 'mod+shift+b' 拆成显示用的按键数组：macOS 是 ['⌘','⇧','B']，其他平台是 ['Ctrl','Shift','B'] */
export function shortcutKeys(combo: string): string[] {
  const parts = combo.toLowerCase().split('+')
  const key = parts[parts.length - 1]
  const label = KEY_LABELS[key] ?? key.toUpperCase()
  const mods = isMac
    ? [parts.includes('mod') && '⌘', parts.includes('alt') && '⌥', parts.includes('shift') && '⇧']
    : [parts.includes('mod') && 'Ctrl', parts.includes('alt') && 'Alt', parts.includes('shift') && 'Shift']
  return [...mods.filter((m): m is string => Boolean(m)), label]
}
