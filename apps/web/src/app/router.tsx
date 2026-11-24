/**
 * [INPUT]: 依赖账号、会话与项目状态，以及工作台壳层和页面组件；定时任务会话按路由注入运行记录。
 * [OUTPUT]: 提供 router，定义创建中对话交接页、登录守卫、独立知识库与媒体工程页面、账号连接生命周期与页面错误边界。旧设置链接保留显式分区，缺省时由工作台选择。
 * [POS]: app 的路由装配层；账号切换时重置会话和项目，再连接对应运行时；知识库路由仅访问账号代理，不初始化会话执行连接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, type ReactNode } from 'react'
import { createBrowserRouter, Navigate, Outlet, useLocation, useParams } from 'react-router'
import { AppShell } from './shell/AppShell'
import { useAuth } from '@/entities/account/store'
import { useSessions } from '@/features/sessions/store'
import { useProjects } from '@/features/projects/store'
import { SETTINGS_SECTIONS } from '@/features/settings/sections'
import { HomePage } from '@/pages/HomePage'
import { LoginPage } from '@/pages/LoginPage'
import { NotFoundPage } from '@/pages/NotFoundPage'
import { RouteErrorPage } from '@/pages/RouteErrorPage'
import { SessionPage } from '@/pages/SessionPage'
import { ScheduleRunMenu, SchedulesPage } from '@/pages/SchedulesPage'
import { useScheduleSupport } from '@/features/schedules/data'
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

// 登录后的公共层：按当前账号连接运行时。账号一变，主进程会重启运行时，前端这边重建连接和会话列表。
// 每个工作台页面维护自己的执行连接，设备配置沿用该连接。
function Authed() {
  const accountId = useAuth((s) => s.account?.id)
  const serverUrl = useAuth((s) => s.account?.server.url)
  useEffect(() => {
    const store = useSessions.getState()
    store.reset()
    useProjects.getState().reset()
    void store.init(accountId && serverUrl ? { accountId, serverUrl } : undefined)
    return () => {
      store.reset()
      useProjects.getState().reset()
    }
  }, [accountId, serverUrl])
  return <Outlet key={`${accountId}:${serverUrl}`} />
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

function SessionRoute() {
  const supported = useScheduleSupport(), query = new URLSearchParams(useLocation().search)
  const { id } = useParams(), plan = supported && query.get('schedule')
  return <SessionPage scheduledConversation={Boolean(plan && query.has('run'))}
    runHistory={plan && id ? <ScheduleRunMenu key={plan} plan={plan} sessionId={id} /> : undefined} />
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
        <Authed />
      </RequireAuth>
    ),
    children: [
      { path: '/sessions/:id/media-projects/:nodeId', element: <MediaProjectPage />, errorElement: <RouteErrorPage /> },
      { path: '/settings/:section?', element: <SettingsRedirect /> },
      {
        path: '/',
        element: <AppShell />,
        children: [
          { index: true, element: <HomePage />, errorElement: <RouteErrorPage /> },
          { path: 'schedules/:planId?', element: <SchedulesPage />, errorElement: <RouteErrorPage /> },
          { path: 'projects/:projectId', element: <HomePage />, errorElement: <RouteErrorPage /> },
          { path: 'sessions/creating/:id', element: <SessionCreationPage />, errorElement: <RouteErrorPage /> },
          { path: 'sessions/:id', element: <SessionRoute />, errorElement: <RouteErrorPage /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
])
