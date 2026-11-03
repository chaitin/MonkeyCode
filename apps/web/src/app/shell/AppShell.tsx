/**
 * [INPUT]: 依赖宿主能力、会话投影、操作恢复、品牌状态、顶部设备入口、导航、工作区面板、搜索、退出与凭证配置弹窗。
 * [OUTPUT]: 普通与设计任务共用悬浮展开的五工具导航，排序仅用独立小手柄，切换工具替换当前面板且终端只在显式打开时创建。提供顶部设备入口、无额外工具标题的工作台布局与窗口标题同步，远程画布启用入口置灰；创建中与普通会话共用圆角容器，普通任务右侧组合独立工具，设计任务在主区复用同一布局。
 * [POS]: 已登录页面的组合根；标题与退出等待生命周期独立于侧栏、设置是否挂载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useRef, useSyncExternalStore, type CSSProperties } from 'react'
import { Outlet, useMatch } from 'react-router'
import { OperationRecovery } from '@/features/sessions/OperationRecovery'
import { LogoutDialog } from '@/features/auth/LogoutDialog'
import { Group, Panel, Separator, useGroupRef, type Layout } from 'react-resizable-panels'
import { SidebarInset, SidebarProvider } from '@monkeyai/ui/components/sidebar'
import { SettingsDialog } from '@/pages/settings/SettingsDialog'
import { ConnectorSetupDialog } from '@/pages/settings/sections/ConnectorSetupDialog'
import { host, windowTarget } from '@/services/host'
import { usePrefs } from '@/shared/prefs/store'
import { useContextPanel } from '@/features/workspace/useContextPanel'
import { AppSidebar } from './AppSidebar'
import { DeviceSwitcher } from './DeviceSwitcher'
import { GlobalHotkeys } from './GlobalHotkeys'
import { SearchDialog } from './SearchDialog'
import { WorkbenchPanels } from '@/features/workspace/WorkbenchPanels'
import { WorkspaceCanvasEntry } from '@/features/workspace/WorkspaceCanvasEntry'
import { WorkspacePanel } from '@/features/workspace/WorkspacePanel'
import { DesignSurfaceNavigation } from '@/features/workspace/DesignSurfaceNavigation'
import { clientTerminals } from '@/services/terminal/index.ts'
import type { WorkbenchTool } from '@/shared/session-ui-state'
import { WorkspaceChatDock } from './WorkspaceChatDock'
import { readSessionUiState, writeSessionUiState } from '@/shared/session-ui-state'
import { SessionNotifications } from '@/features/sessions/SessionNotifications'
import { errorMessage } from '@/shared/errors'
import { useSessions } from '@/features/sessions/store'
import { BrowserControlPanel } from '@/features/browser-control/BrowserControl'
import { useBranding, useBrandingTitle } from '@/entities/branding/useBranding'

// 三栏工作台：侧栏 | 主区（路由出口） | 右栏（只在会话路由存在，可折叠、可拖宽）。
// 桌面端由 main.tsx 的 .app-titlebar 充当标题栏，这里只按 --titlebar-height 让出高度。
// 会话页通过 header 展开面板，新建页只保留收起侧栏后的展开按钮。
export function AppShell() {
  const branding = useBranding()
  useBrandingTitle(branding)
  const sidebarOpen = usePrefs((s) => s.sidebarOpen)
  // 拖过手柄才有值；没有就让组件用默认的 16rem
  const sidebarWidth = usePrefs((s) => s.sidebarWidth)
  const update = usePrefs((s) => s.update)
  const prefWorkspaceChatSide = usePrefs((s) => s.workspaceChatSide)
  const context = useContextPanel()
  const terminalAvailable = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  const replaceTool = (from: WorkbenchTool, to: WorkbenchTool) => {
    context.replaceTool(from, to)
    if (to === 'terminal' && from !== 'terminal') { const entry = clientTerminals.session(context.scope); void entry.firstOpen().catch(error => entry.report(error)) }
  }
  // 工作区只需要当前会话的工作目录和改动文件；壳层把它们从会话投影里取出来，workspace 不读会话 store
  const sessionId = context.scope.sessionId
  const workspaceChatSide = (sessionId && readSessionUiState(sessionId).workspaceChatSide) || prefWorkspaceChatSide
  const cwd = useSessions((s) => (sessionId ? s.views[sessionId]?.cwd : undefined))
  const files = useSessions((s) => (sessionId ? s.views[sessionId]?.files : undefined))
  const canvasDisabled = useSessions(s => { const view = s.views[sessionId]; return !s.ready || !view || view.status === 'running' || Boolean(view.sending || view.configuring || view.pendingExpertSwitch || view.ask || view.question || view.queue?.submittingId) })
  const creatingSession = useMatch('/sessions/creating/:id')
  // 创建中先用相同圆角与边距，避免切入真实会话时整个对话框跳位；设计会话自己有圆角分块。
  const designSession = useSessions((s) => Boolean(sessionId && s.views[sessionId]?.design))
  const sideWorkspaceVisible = context.visible && !(designSession && windowTarget()?.transport !== 'relay')
  const cardConversation = Boolean(creatingSession || sessionId) && !designSession
  const cardWorkspace = cardConversation && sideWorkspaceVisible
  const groupRef = useGroupRef()
  const appliedVisibility = useRef<boolean | null>(null)
  const handleLayoutChanged = useCallback(
    (layout: Layout) => {
      // 动态面板注册完才设置比例；普通更新和用户拖动不重置布局。
      const hasWorkspace = layout.workspace !== undefined
      if (hasWorkspace !== sideWorkspaceVisible || appliedVisibility.current === sideWorkspaceVisible) return
      appliedVisibility.current = sideWorkspaceVisible
      if (sideWorkspaceVisible) groupRef.current?.setLayout({ conversation: 40, workspace: 60 })
    },
    [sideWorkspaceVisible, groupRef],
  )
  return (
    <SidebarProvider
      className="app-shell"
      // 收起态图标栏。3rem 对齐 sidebar.css 里 32px 按钮的 8px 侧内边距，紧凑但不贴边。
      // 展开宽度跟着偏好走：侧栏右缘手柄拖完把像素宽度存回来，下次启动照旧。
      style={{ '--sidebar-width-icon': '3rem', ...(sidebarWidth ? { '--sidebar-width': `${sidebarWidth}px` } : null) } as CSSProperties}
      open={sidebarOpen}
      onOpenChange={(open) => update({ sidebarOpen: open })}
    >
      <GlobalHotkeys />
      <DeviceSwitcher />
      <AppSidebar onResize={(width) => update({ sidebarWidth: width })} />
      <SidebarInset className="app-viewport flex min-w-0 flex-col overflow-hidden">
        <OperationRecovery />
        <div className={cardConversation ? `workspace-stage${workspaceChatSide === 'right' ? ' is-chat-right' : ''}${sideWorkspaceVisible ? '' : ' is-single'}` : 'workspace-stage-slot'}>
          <Group groupRef={groupRef} onLayoutChanged={handleLayoutChanged} orientation="horizontal" className="min-h-0 flex-1">
            <Panel id="conversation" defaultSize="40%" minSize="25%" className="min-w-0">
              <div className={cardConversation ? 'workspace-stage-card h-full min-w-0' : 'h-full min-w-0 overflow-x-hidden overflow-y-auto'}>
                {cardWorkspace && <WorkspaceChatDock side={workspaceChatSide} onSideChange={side => { if (sessionId) writeSessionUiState(sessionId, { workspaceChatSide: side }); update({ workspaceChatSide: side }) }} />}
                <Outlet />
              </div>
            </Panel>
            {sideWorkspaceVisible && (
              <>
                <Separator className={cardWorkspace ? 'workspace-stage-gap' : 'w-px bg-border/50 transition-colors hover:bg-border data-[resize-handle-active]:bg-border'} />
                <Panel id="workspace" defaultSize="60%" minSize="35%" maxSize="75%" className="min-w-0">
                  <WorkbenchPanels key={JSON.stringify(context.scope)} scope={context.scope} panels={context.panels} onClose={context.closeTool} onReorder={context.reorder}
                    renderNavigation={tool => <DesignSurfaceNavigation active={tool} deck={false} changeCount={context.view.changeCount} terminalAvailable={Boolean(terminalAvailable)}
                      onCanvas={() => replaceTool(tool, 'canvas')} onBrowser={() => replaceTool(tool, 'browser')} onWorkspace={tab => replaceTool(tool, tab)} />}
                    renderPanel={(tool, active) => tool === 'canvas' ? <WorkspaceCanvasEntry unavailable={windowTarget()?.transport === 'relay'} disabled={canvasDisabled} onEnable={async () => { try { await useSessions.getState().setExpert(sessionId, 'monkeyai-design') } catch (error) { throw new Error(errorMessage(error)) } }} /> : <WorkspacePanel cwd={cwd} files={files} fixedTab={tool} active={active}
                      browserControl={host.features?.browserControl !== false && <BrowserControlPanel key={JSON.stringify(context.scope)} scope={context.scope} active={active && tool === 'browser'} />} />} />
                </Panel>
              </>
            )}
          </Group>
        </div>
      </SidebarInset>
      <SettingsDialog />
      <LogoutDialog />
      <SearchDialog />
      <ConnectorSetupDialog />
      <SessionNotifications />
    </SidebarProvider>
  )
}
