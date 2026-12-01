/**
 * [INPUT]: 依赖账号、会话与项目状态，以及工作台壳层和页面组件；本机与远程设备按协商展示计划，云电脑兼容旧会话提醒，定时任务会话按路由注入运行记录。
 * [OUTPUT]: 提供 router，定义创建中对话交接页、登录守卫、独立知识库与媒体工程页面、账号连接生命周期与页面错误边界。旧设置链接保留显式分区，缺省时由工作台选择。
 * [POS]: app 的路由装配层；账号切换时重置会话和项目，再连接对应运行时；知识库路由仅访问账号代理，不初始化会话执行连接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useSyncExternalStore, type ReactNode } from 'react'
import { createBrowserRouter, Navigate, Outlet, useLocation, useParams } from 'react-router'
import { AppShell } from './shell/AppShell'
import { CreatedResourceCard } from './shell/CreatedResourceCard'
import { CreationReceiptRenderer } from '@/features/sessions/CreatedResourceCard'
import { useAuth } from '@/entities/account/store'
import { AccountWorkspace } from './AccountWorkspace'
import { SETTINGS_SECTIONS } from '@/features/settings/sections'
import { HomePage } from '@/pages/HomePage'
import { LoginPage } from '@/pages/LoginPage'
import { NotFoundPage } from '@/pages/NotFoundPage'
import { RouteErrorPage } from '@/pages/RouteErrorPage'
import { SessionPage } from '@/pages/SessionPage'
import { ScheduleRunMenu, SchedulesPage } from '@/pages/SchedulesPage'
import { SessionRemindersPage } from '@/pages/SessionRemindersPage'
import { onConnection } from '@/services/acp'
import { clientSessionReads } from '@/services/acp/session-reads'
import { useScheduleSupport } from '@/features/schedules/data'
import { useSessions } from '@/features/sessions/store'
import { SessionCreationPage } from '@/pages/SessionCreationPage'
import { MediaProjectPage } from '@/pages/MediaProjectPage'
import { KnowledgeBasePage } from '@/pages/KnowledgeBasePage'

// 未登录一律去登录页；已登录访问登录页则回工作台。登录态在启动时已从宿主取好，这里不会是 unknown。
function RequireAuth({ children }: { children: ReactNode }) {
  const status = useAuth((s) => s.status)
  const location = useLocation()
  if (status !== 'authenticated') return <Navigate to="/login" replace state={{ from: location.pathname }} />
  return children
}

// 已登录时进登录页会被弹回工作台；带 ?add=1 是设置里的"添加账号"，允许进入。
// 登录页自己按登录态决定要不要给"返回"，这个参数只管放行。
function GuestOnly({ children }: { children: ReactNode }) {
  const status = useAuth((s) => s.status)
  const { search } = useLocation()
  const adding = new URLSearchParams(search).has('add')
  if (status === 'authenticated' && !adding) return <Navigate to="/" replace />
  return children
}

function SchedulesRoute() {
  const reminders = useSyncExternalStore(onConnection, clientSessionReads.remindersAvailable)
  const schedules = useScheduleSupport()
  return reminders && !schedules ? <SessionRemindersPage /> : <SchedulesPage />
}

function SessionRoute() {
  const supported = useScheduleSupport(), query = new URLSearchParams(useLocation().search)
  const { id } = useParams()
  const session = useSessions(s => s.sessions.find(item => item.id === id))
  const plan = supported && (query.get('schedule') || session?.schedulePlanId)
  const run = query.get('run') ?? (plan === session?.schedulePlanId ? session?.scheduleRunId : null) ?? null
  return <SessionPage scheduledConversation={Boolean(plan && run)}
    runHistory={plan && id ? <ScheduleRunMenu key={plan} plan={plan} selected={run} /> : undefined} />
}

// 兼容原来的设置链接；直接访问时在首页上打开对应分区的弹窗。
function SettingsRedirect() {
  const { section } = useParams()
  const id = SETTINGS_SECTIONS.find((s) => s.id === section)?.id ?? ''
  return <Navigate to={`/?settings=${id}`} replace />
}

// 桌面壳经 app:// 标准协议加载，浏览器版按根路径部署，两边都是标准 history 路由。
// 渲染异常就近由 errorElement 接住：页面内的错误保留侧栏，壳本身的错误才整页替换。
export const router = createBrowserRouter([
  {
    path: '/knowledge-bases/:id',
    element: <RequireAuth><KnowledgeBasePage /></RequireAuth>,
    errorElement: <RouteErrorPage />,
  },
  {
    path: '/login',
    errorElement: <RouteErrorPage />,
    element: (
      <GuestOnly>
        <LoginPage />
      </GuestOnly>
    ),
  },
  {
    errorElement: <RouteErrorPage />,
    element: (
      <RequireAuth>
        <AccountWorkspace><Outlet /></AccountWorkspace>
      </RequireAuth>
    ),
    children: [
      { path: '/sessions/:id/media-projects/:nodeId', element: <MediaProjectPage />, errorElement: <RouteErrorPage /> },
      { path: '/settings/:section?', element: <SettingsRedirect /> },
      {
        path: '/',
        element: <CreationReceiptRenderer.Provider value={CreatedResourceCard}><AppShell /></CreationReceiptRenderer.Provider>,
        children: [
          { index: true, element: <HomePage />, errorElement: <RouteErrorPage /> },
          { path: 'schedules/:planId?', element: <SchedulesRoute />, errorElement: <RouteErrorPage /> },
          { path: 'projects/:projectId', element: <HomePage />, errorElement: <RouteErrorPage /> },
          { path: 'sessions/creating/:id', element: <SessionCreationPage />, errorElement: <RouteErrorPage /> },
          { path: 'sessions/:id', element: <SessionRoute />, errorElement: <RouteErrorPage /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
])
