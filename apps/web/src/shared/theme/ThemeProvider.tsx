/**
 * [INPUT]: 依赖界面偏好和系统明暗模式。
 * [OUTPUT]: 提供 useIsDark 与 ThemeProvider，应用主题、预设/自定义强调色、自定义背景、选择列表默认值和原生窗口占位缩放系数，并载入主题揭开样式。自定义色只在普通明暗主题写入用户气泡原色；冰川蓝和磨砂灰保留自身纸色，切回预设时清除自定义变量。
 * [POS]: 共享主题接缝；终端等内容组件读取解析后的明暗状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react'
import { uiScaleFactor } from '@monkeyai/host-bridge'
import { SelectContentDefaultsProvider } from '@monkeyai/ui/components/select'
import { usePrefs } from '@/shared/prefs/store'
import { ThemeBackground } from './ThemeBackground'
import { customAccentVars, userBubbleVars } from './custom-accent'
import { useEffectiveAppearance } from './useEffectiveAppearance'
import './theme-transition.css'

// 只创建一次 MediaQueryList；getSnapshot 每次渲染都会被调用，不能在里面反复 matchMedia
const media = window.matchMedia('(prefers-color-scheme: dark)')
const subscribe = (onChange: () => void) => {
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}
const getSystemDark = () => media.matches
const embossedSelectDefaults = { align: 'start', alignItemWithTrigger: false } as const
const defaultSelectDefaults = {}

/** 解析后的暗色状态：偏好为 system 时跟随系统 */
export function useIsDark(): boolean {
  const theme = usePrefs((s) => s.theme)
  const systemDark = useSyncExternalStore(subscribe, getSystemDark)
  if (theme === 'century-blue') return false
  return theme === 'dark' || theme === 'textured-gray' || (theme === 'system' && systemDark)
}

// 把解析后的明暗模式同步到 <html class="dark">，主题色同步到 <html data-accent>。
// shadcn 的 dark 变体靠这个 class，主题色的取值在 @monkeyai/ui 的 theme.css 里按 data-accent 选。
// 用布局阶段的 effect：偏好在挂载前就读好了，首帧绘制前写上，启动时不会先闪一下默认颜色。
export function ThemeProvider({ children }: { children: ReactNode }) {
  const dark = useIsDark()
  const theme = usePrefs((s) => s.theme)
  const customAccent = usePrefs((s) => s.customAccent)
  // 强调色的来源可能是服务端、OEM profile 或用户，统一由 useEffectiveAppearance 合并。
  // 六位色号（任意来源）都走 custom 通道写 CSS 变量：data-accent 只认固定八档标识，
  // 把 hex 写进 data-accent 会让 var(--primary) 全部落到兜底值。
  const appearance = useEffectiveAppearance()
  const accent = appearance.accentKind === 'hex' ? 'custom' : appearance.accent
  const wideChat = usePrefs(s => s.wideChat)
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-wide-chat', wideChat)
  }, [wideChat])
  const uiScale = usePrefs((s) => s.uiScale)
  useLayoutEffect(() => {
    // 页面缩放由桌面宿主执行；这里只供原生标题栏的 CSS 占位换算，不能再给 DOM 叠加 zoom。
    document.documentElement.style.setProperty('--ui-scale', String(uiScaleFactor(uiScale)))
  }, [uiScale])
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    const named = theme === 'century-blue' || theme === 'textured-gray' ? theme : ''
    if (named) document.documentElement.dataset.theme = named
    else delete document.documentElement.dataset.theme
  }, [dark, theme])
  useLayoutEffect(() => {
    document.documentElement.dataset.accent = accent
    if (accent !== 'custom') return
    const style = document.documentElement.style
    const named = theme === 'century-blue' || theme === 'textured-gray'
    // 自定义色既可能来自用户调色盘，也可能来自 OEM profile；两者共用同一条通道。
    const color = accent === 'custom' && appearance.accentSource === 'user' ? customAccent : appearance.accent
    const variables = { ...customAccentVars(color, dark), ...(named ? {} : userBubbleVars(color, dark)) }
    style.removeProperty('--user-bubble-edge')
    for (const [name, value] of Object.entries(variables)) style.setProperty(name, value)
    return () => {
      style.removeProperty('--user-bubble-edge')
      for (const name of Object.keys(variables)) style.removeProperty(name)
    }
  }, [accent, customAccent, dark, theme, appearance.accent, appearance.accentSource])
  return <SelectContentDefaultsProvider value={theme === 'textured-gray' || theme === 'century-blue' ? embossedSelectDefaults : defaultSelectDefaults}><ThemeBackground />{children}</SelectContentDefaultsProvider>
}
