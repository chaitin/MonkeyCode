import { useCallback, useEffect } from 'react'
import { Outlet, useNavigate } from 'react-router'
import { Group, Panel, Separator } from 'react-resizable-panels'
import { SidebarInset, SidebarProvider } from '@monkeyai/ui/components/sidebar'
import { useAuth } from '@/features/auth/store'
import { useSessions } from '@/features/sessions/store'
import { usePrefs } from '@/shared/prefs/store'
import { useHotkey } from '@/shared/hotkeys/useHotkey'
import { useContextPanel } from '@/shared/layout/useContextPanel'
import { AppSidebar } from './AppSidebar'
import { ContextPanel } from './ContextPanel'

// 三栏工作台：侧栏 | 主区（路由出口） | 右栏（只在会话路由存在，可折叠、可拖宽）。
// 标题栏用系统原生的；应用内没有顶部工具条，每个页面自带 PageHeader，收起的面板从那里重新打开。
export function AppShell() {
  const navigate = useNavigate()
  const sidebarOpen = usePrefs((s) => s.sidebarOpen)
  const update = usePrefs((s) => s.update)
  const context = useContextPanel()
  const accountId = useAuth((s) => s.account?.id)

  // 运行时按账号 profile 启动；账号一变，主进程会重启运行时，前端这边重建连接和会话列表
  useEffect(() => {
    const store = useSessions.getState()
    store.reset()
    void store.init()
    return () => store.reset()
  }, [accountId])

  useHotkey('mod+n', useCallback(() => navigate('/'), [navigate]))
  useHotkey('mod+,', useCallback(() => navigate('/settings'), [navigate]))
  useHotkey(
    'mod+shift+b',
    useCallback(() => {
      if (context.available) context.toggle()
    }, [context]),
  )

  return (
    <SidebarProvider open={sidebarOpen} onOpenChange={(open) => update({ sidebarOpen: open })}>
      <AppSidebar />
      <SidebarInset className="flex h-svh min-w-0 flex-col overflow-hidden">
        <Group orientation="horizontal" className="min-h-0 flex-1">
          <Panel defaultSize="68%" minSize="40%" className="min-w-0">
            <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto">
              <Outlet />
            </div>
          </Panel>
          {context.visible && (
            <>
              <Separator className="w-px bg-border transition-colors hover:bg-primary/40 data-[resize-handle-active]:bg-primary" />
              <Panel defaultSize="32%" minSize="22%" maxSize="55%" className="min-w-0">
                <ContextPanel />
              </Panel>
            </>
          )}
        </Group>
      </SidebarInset>
    </SidebarProvider>
  )
}
