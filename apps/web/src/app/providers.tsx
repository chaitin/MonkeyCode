import type { ReactNode } from 'react'
import { Toaster } from '@monkeyai/ui/components/sonner'
import { TooltipProvider } from '@monkeyai/ui/components/tooltip'
import { usePrefs } from '@/shared/prefs/store'
import { ThemeProvider } from '@/shared/theme/ThemeProvider'

// 组合根：所有 Provider 只在这里叠。
export function Providers({ children }: { children: ReactNode }) {
  const theme = usePrefs((s) => s.theme)
  return (
    <ThemeProvider>
      <TooltipProvider>
        {children}
        <Toaster theme={theme} position="bottom-right" />
      </TooltipProvider>
    </ThemeProvider>
  )
}
