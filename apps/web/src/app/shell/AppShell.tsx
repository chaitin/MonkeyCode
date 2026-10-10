/**
 * [INPUT]: 依赖会话投影、品牌状态、导航、工作区面板与凭证配置弹窗。
 * [OUTPUT]: 提供工作台布局与当前账号的窗口标题同步。
 * [POS]: 已登录页面的组合根；标题生命周期独立于侧栏是否挂载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useRef, type CSSProperties } from 'react'
import { Outlet } from 'react-router'
import { Group, Panel, Separator, useGroupRef, type Layout } from 'react-resizable-panels'
import { SidebarInset, SidebarProvider } from '@monkeyai/ui/components/sidebar'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { SettingsDialog } from '@/pages/settings/SettingsDialog'
import { ConnectorSetupDialog } from '@/pages/settings/sections/ConnectorSetupDialog'
import { usePrefs } from '@/shared/prefs/store'
import { useContextPanel } from '@/features/workspace/useContextPanel'
import { AppSidebar } from './AppSidebar'
import { GlobalHotkeys } from './GlobalHotkeys'
import { WorkspacePanel } from '@/features/workspace/WorkspacePanel'
import { WorkspaceChatDock } from './WorkspaceChatDock'
import { readSessionUiState, writeSessionUiState } from '@/shared/session-ui-state'
import { SessionNotifications } from '@/features/sessions/SessionNotifications'
import { useSessions } from '@/features/sessions/store'
import { BrowserControlPanel } from '@/features/browser-control/BrowserControl'
import { BillingSync } from '@/features/billing/BillingSync'
import { useBranding, useBrandingTitle } from '@/entities/branding/useBranding'

// 三栏工作台：侧栏 | 主区（路由出口） | 右栏（只在会话路由存在，可折叠、可拖宽）。
// 桌面端由 main.tsx 的 .app-titlebar 充当标题栏，这里只按 --titlebar-height 让出高度。
// 会话页通过 header 展开面板，新建页只保留收起侧栏后的展开按钮。
export function AppShell() {
  const branding = useBranding()
  useBrandingTitle(branding)
  const { isOpen: settingsOpen, section: settingsSection } = useSettingsDialog()
  const ready = useSessions(s => s.ready)
  const billingActive = useSessions(s => s.sessions.some(session => session.status === 'running') || Object.values(s.views).some(view => view.tasks?.some(task => task.status === 'running')))
  const sidebarOpen = usePrefs((s) => s.sidebarOpen)
  const update = usePrefs((s) => s.update)
  const prefWorkspaceChatSide = usePrefs((s) => s.workspaceChatSide)
  const context = useContextPanel()
  // 工作区只需要当前会话的工作目录和改动文件；壳层把它们从会话投影里取出来，workspace 不读会话 store
  const sessionId = context.scope.sessionId
  const workspaceChatSide = (sessionId && readSessionUiState(sessionId).workspaceChatSide) || prefWorkspaceChatSide
  const cwd = useSessions((s) => (sessionId ? s.views[sessionId]?.cwd : undefined))
  const files = useSessions((s) => (sessionId ? s.views[sessionId]?.files : undefined))
  // 设计会话自己有圆角分块；普通任务打开工作区时，才把对话和工作区收成两张卡片。
  const designSession = useSessions((s) => Boolean(sessionId && s.views[sessionId]?.design))
  const cardWorkspace = context.visible && !designSession
  const groupRef = useGroupRef()
  const appliedVisibility = useRef<boolean | null>(null)
  const handleLayoutChanged = useCallback(
    (layout: Layout) => {
      // 动态面板注册完才设置比例；普通更新和用户拖动不重置布局。
      const hasWorkspace = layout.workspace !== undefined
      if (hasWorkspace !== context.visible || appliedVisibility.current === context.visible) return
      appliedVisibility.current = context.visible
      if (context.visible) groupRef.current?.setLayout({ conversation: 40, workspace: 60 })
    },
    [context.visible, groupRef],
  )
  return (
    <SidebarProvider
      className="app-shell"
      // 收起态图标栏。3rem 对齐 sidebar.css 里 32px 按钮的 8px 侧内边距，紧凑但不贴边。
      style={{ '--sidebar-width-icon': '3rem' } as CSSProperties}
      open={sidebarOpen}
      onOpenChange={(open) => update({ sidebarOpen: open })}
    >
      <GlobalHotkeys />
      <AppSidebar />
      <SidebarInset className="app-viewport flex min-w-0 flex-col overflow-hidden">
        <div className={cardWorkspace ? `workspace-stage${workspaceChatSide === 'right' ? ' is-chat-right' : ''}` : 'workspace-stage-slot'}>
          <Group groupRef={groupRef} onLayoutChanged={handleLayoutChanged} orientation="horizontal" className="min-h-0 flex-1">
            <Panel id="conversation" defaultSize="40%" minSize="25%" className="min-w-0">
              <div className={cardWorkspace ? 'workspace-stage-card h-full min-w-0' : 'h-full min-w-0 overflow-x-hidden overflow-y-auto'}>
                {cardWorkspace && <WorkspaceChatDock side={workspaceChatSide} onSideChange={side => { if (sessionId) writeSessionUiState(sessionId, { workspaceChatSide: side }); update({ workspaceChatSide: side }) }} />}
                <Outlet />
              </div>
            </Panel>
            {context.visible && (
              <>
                <Separator className={cardWorkspace ? 'workspace-stage-gap' : 'w-px bg-border/50 transition-colors hover:bg-border data-[resize-handle-active]:bg-border'} />
                <Panel id="workspace" defaultSize="60%" minSize="35%" maxSize="75%" className="min-w-0">
                  <WorkspacePanel cwd={cwd} files={files} browserControl={<BrowserControlPanel key={JSON.stringify(context.scope)} scope={context.scope} active={context.view.tab === 'browser'} />} />
                </Panel>
              </>
            )}
          </Group>
        </div>
      </SidebarInset>
      <SettingsDialog />
      <ConnectorSetupDialog />
      <BillingSync ready={ready} active={billingActive || (settingsOpen && settingsSection === 'billing')} />
      <SessionNotifications />
    </SidebarProvider>
  )
}
