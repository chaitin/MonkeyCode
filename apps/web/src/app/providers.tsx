import type { ReactNode } from 'react'
import { Toaster } from '@monkeyai/ui/components/sonner'
import { TooltipProvider } from '@monkeyai/ui/components/tooltip'
import { usePrefs } from '@/shared/prefs/store'
import { ThemeProvider } from '@/shared/theme/ThemeProvider'
import { EditContextMenu } from '@/shared/edit-menu/EditContextMenu'
import { UpdateDialog } from '@/features/updates/UpdateDialog'
import '@/shared/notifications.css'

// 组合根：所有 Provider 只在这里叠。
export function Providers({ children }: { children: ReactNode }) {
  const theme = usePrefs((s) => s.theme)
  return (
    <ThemeProvider>
      <TooltipProvider>
        {children}
        {/* Electron 没有默认右键菜单，输入框的剪切/复制/粘贴由它补上 */}
        <EditContextMenu />
        <UpdateDialog />
        <Toaster theme={theme} position="top-center" offset={64} mobileOffset={64} closeButton />
      </TooltipProvider>
    </ThemeProvider>
  )
}
