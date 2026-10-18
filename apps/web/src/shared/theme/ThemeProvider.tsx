/**
 * [INPUT]: 依赖界面偏好和系统明暗模式。
 * [OUTPUT]: 提供 useIsDark 与 ThemeProvider，向根元素应用主题和强调色。
 * [POS]: 共享主题接缝；终端等内容组件读取解析后的明暗状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react'
import { usePrefs } from '@/shared/prefs/store'

// 只创建一次 MediaQueryList；getSnapshot 每次渲染都会被调用，不能在里面反复 matchMedia
const media = window.matchMedia('(prefers-color-scheme: dark)')
const subscribe = (onChange: () => void) => {
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}
const getSystemDark = () => media.matches

/** 解析后的暗色状态：偏好为 system 时跟随系统 */
export function useIsDark(): boolean {
  const theme = usePrefs((s) => s.theme)
  const systemDark = useSyncExternalStore(subscribe, getSystemDark)
  return theme === 'dark' || (theme === 'system' && systemDark)
}

// 把解析后的明暗模式同步到 <html class="dark">，主题色同步到 <html data-accent>。
// shadcn 的 dark 变体靠这个 class，主题色的取值在 @monkeyai/ui 的 theme.css 里按 data-accent 选。
// 用布局阶段的 effect：偏好在挂载前就读好了，首帧绘制前写上，启动时不会先闪一下默认颜色。
export function ThemeProvider({ children }: { children: ReactNode }) {
  const dark = useIsDark()
  const accent = usePrefs((s) => s.accent)
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])
  useLayoutEffect(() => {
    document.documentElement.dataset.accent = accent
  }, [accent])
  return children
}
