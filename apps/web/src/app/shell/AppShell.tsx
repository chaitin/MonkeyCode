/**
 * [INPUT]: 依赖会话路由、工作区作用域、操作恢复、配置订阅与同步、品牌状态、导航、工作区面板、搜索、退出、凭证配置与手机配对弹窗。
 * [OUTPUT]: 所有会话共用四边停靠和工具插槽；桌面顶栏不显示设备标记，会话从侧栏切换。
 * [POS]: 已登录页面的组合根；向操作恢复入口提供当前设备的本地化连接器目录。账号恢复复用全局通知，标题与退出等待生命周期独立于侧栏、设置是否挂载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { CSSProperties } from 'react'
import { useIsMobile } from '@monkeyai/ui/hooks/use-mobile'
import { AccountRecovery } from '@/features/auth/AccountRecovery'
import { useSettings } from '@/features/settings/store'
import { useLocalizedConfig } from '@/features/settings/useLocalized'
import { Outlet, useMatch, useSearchParams } from 'react-router'
import { ScheduleRail, ScheduleNotifications, ScheduleTabs } from '@/pages/SchedulesPage'
import { useScheduleSupport } from '@/features/schedules/data'
import { OperationRecovery } from '@/features/sessions/OperationRecovery'
import { LogoutDialog } from '@/features/auth/LogoutDialog'
import { SidebarInset, SidebarProvider } from '@monkeyai/ui/components/sidebar'
import { SettingsDialog } from '@/pages/settings/SettingsDialog'
import { ConnectorSetupDialog } from '@/pages/settings/sections/ConnectorSetupDialog'
import { PhonePairingHost } from '@/features/pairing/PhonePairingHost'
import { usePrefs } from '@/shared/prefs/store'
import { useContextPanel } from '@/features/workspace/useContextPanel'
import { AppSidebar } from './AppSidebar'
import { useSidebarPreview } from './useSidebarPreview'
import { useWindowDevice } from './WindowDeviceLabel'
import { GlobalHotkeys } from './GlobalHotkeys'
import { SearchDialog } from './SearchDialog'
import { SessionWorkspace } from '@/features/workspace/SessionWorkspace'
import { SessionNotifications } from '@/features/sessions/SessionNotifications'
import { useBranding, useBrandingTitle } from '@/entities/branding/useBranding'

// 侧栏之外只有一个会话工作区：路由提供对话与工具内容，停靠和尺寸由壳层持有。
// 桌面端由 main.tsx 的 .app-titlebar 充当标题栏，这里只按 --titlebar-height 让出高度。
// 会话页通过 header 展开面板，新建页只保留收起侧栏后的展开按钮。
export function AppShell() {
  const branding = useBranding()
  const connectors = useLocalizedConfig()?.server?.connectors
  useBrandingTitle(branding)
  const sidebarOpen = usePrefs((s) => s.sidebarOpen)
  const device = useWindowDevice()
  // 拖过手柄才有值；没有就让组件用默认的 16rem
  const sidebarWidth = usePrefs((s) => s.sidebarWidth)
  const update = usePrefs((s) => s.update)
  const context = useContextPanel()
  const sessionId = context.scope.sessionId
  const creatingSession = useMatch('/sessions/creating/:id')
  const sessionRoute = Boolean(creatingSession || sessionId)
  const mobile = useIsMobile()
  const sidebarPreview = useSidebarPreview(!sidebarOpen && !mobile)
  const [query] = useSearchParams()
  const schedulesSupported = useScheduleSupport()
  const plan = sessionId && schedulesSupported && query.get('schedule')
  const content = sessionRoute ? <SessionWorkspace scope={context.scope} visible={context.visible}><Outlet /></SessionWorkspace> : <Outlet />
  return (
    <SidebarProvider
      className="app-shell"
      data-session-route={sessionRoute || undefined}
      // 桌面窄栏让面板左距与顶距相等，图标保持原有点击面积。
      // 展开宽度跟着偏好走：侧栏右缘手柄拖完把像素宽度存回来，下次启动照旧。
      style={{ '--sidebar-width-icon': 'var(--compact-rail-width, 3.75rem)', ...(sidebarWidth ? { '--sidebar-width': `${sidebarWidth}px` } : null) } as CSSProperties}
      open={sidebarOpen}
      onOpenChange={(open) => update({ sidebarOpen: open })}
    >
      <GlobalHotkeys />
      <AppSidebar preview={sidebarPreview} devicePlatform={device.platform} onResize={(width) => update({ sidebarWidth: width })} />
      <SidebarInset className="app-viewport flex min-w-0 flex-col overflow-hidden">
        <AccountRecovery settings={useSettings} />
        <OperationRecovery connectors={connectors} />
        {plan && sessionId ? <>
          <header className="schedule-header schedule-session-header"><ScheduleTabs /></header>
          <div className="schedule-detail"><div className="schedule-chat">{content}</div><ScheduleRail plan={plan} sessionId={sessionId} /></div>
        </> : content}
        <ScheduleNotifications />
      </SidebarInset>
      <SettingsDialog />
      <LogoutDialog />
      <SearchDialog />
      <ConnectorSetupDialog />
      <PhonePairingHost />
      <SessionNotifications />
    </SidebarProvider>
  )
}
