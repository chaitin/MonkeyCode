import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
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

// 把解析后的主题同步到 <html class="dark">。shadcn 的 dark 变体靠这个 class。
export function ThemeProvider({ children }: { children: ReactNode }) {
  const dark = useIsDark()
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])
  return children
}
