import type { ReactNode } from 'react'
import { TooltipProvider } from '@monkeyai/ui/components/tooltip'
import { ThemeProvider } from '@/shared/theme/ThemeProvider'

// 组合根：所有 Provider 只在这里叠。
export function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider>
      <TooltipProvider>{children}</TooltipProvider>
    </ThemeProvider>
  )
}
