import { useEffect, type ReactNode } from 'react'
import { usePrefs } from '@/shared/prefs/store'

// 把偏好里的主题同步到 <html class="dark">。shadcn 的 dark 变体靠这个 class。
export function ThemeProvider({ children }: { children: ReactNode }) {
  const theme = usePrefs((s) => s.theme)

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches)
      document.documentElement.classList.toggle('dark', dark)
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])

  return children
}
