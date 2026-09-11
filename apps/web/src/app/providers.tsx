import type { ReactNode } from 'react'
import { Toaster } from '@monkeyai/ui/components/sonner'
import { TooltipProvider } from '@monkeyai/ui/components/tooltip'
import { usePrefs } from '@/shared/prefs/store'
import { ThemeProvider } from '@/shared/theme/ThemeProvider'
import { UpdateDialog } from '@/features/updates/UpdateDialog'
import '@/shared/notifications.css'

// 组合根：所有 Provider 只在这里叠。
export function Providers({ children }: { children: ReactNode }) {
  const theme = usePrefs((s) => s.theme)
  return (
    <ThemeProvider>
      <TooltipProvider>
        {children}
        <UpdateDialog />
        <Toaster theme={theme} position="top-center" offset={64} mobileOffset={64} closeButton />
      </TooltipProvider>
    </ThemeProvider>
  )
}
