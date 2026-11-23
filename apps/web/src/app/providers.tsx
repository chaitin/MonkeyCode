/**
 * [INPUT]: 依赖主题偏好、共享提示组件，编辑、更新、反馈功能与工具卡片的连接名映射；全局引入提示和运行指示样式。
 * [OUTPUT]: 提供 Providers，装配全局弹窗和随主题变色的通知。向窄屏设置提供通知区下沿。
 * [POS]: app 的 UI 组合层；反馈和更新弹窗在路由外各挂载一份。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
import { Toaster } from '@monkeyai/ui/components/sonner'
import { TooltipProvider } from '@monkeyai/ui/components/tooltip'
import { ThemeProvider, useIsDark } from '@/shared/theme/ThemeProvider'
import { EditContextMenu } from '@/shared/edit-menu/EditContextMenu'
import { UpdateDialog } from '@/features/updates/UpdateDialog'
import { FeedbackDialog } from '@/features/feedback/FeedbackDialog'
import { ServerLabelsProvider } from '@/features/settings/ServerLabelsProvider'
import '@/shared/notifications.css'
// 运行指示（进行中节点、状态行扫光）横跨会话、计划进度和子任务多个组件，和提示样式一样在组合根引入一次
import '@/shared/ui/activity.css'

// -------------------- 窄屏设置的通知占位 --------------------
function measureNotificationRegion(region: HTMLDivElement | null) {
  if (!region) return
  const style = document.documentElement.style
  const observer = new ResizeObserver(([entry]) => {
    if (entry.contentRect.height) style.setProperty('--settings-notice-bottom', `calc(var(--settings-notice-top) + ${entry.contentRect.height}px)`)
    else style.removeProperty('--settings-notice-bottom')
  })
  observer.observe(region)
  return () => {
    observer.disconnect()
    style.removeProperty('--settings-notice-bottom')
  }
}

export function Providers({ children }: { children: ReactNode }) {
  const dark = useIsDark()
  return (
    <ThemeProvider>
      <TooltipProvider>
        <ServerLabelsProvider>{children}</ServerLabelsProvider>
        {/* Electron 没有默认右键菜单，输入框的剪切/复制/粘贴由它补上 */}
        <EditContextMenu />
        <UpdateDialog />
        {/* 反馈从侧栏底部和画布帮助菜单都能打开，弹窗只挂一份，草稿在关掉后还留着 */}
        <FeedbackDialog />
        <div className="app-notifications" ref={measureNotificationRegion}>
          <Toaster theme={dark ? 'dark' : 'light'} position="top-center" offset="var(--app-toast-top)" mobileOffset={{ top: 'var(--app-toast-top)', left: 16, right: 16 }} closeButton />
        </div>
      </TooltipProvider>
    </ThemeProvider>
  )
}
