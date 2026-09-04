import type { ReactNode } from 'react'
import { createBrowserRouter, Navigate, useLocation } from 'react-router'
import { AppShell } from './shell/AppShell'
import { useAuth } from '@/features/auth/store'
import { HomePage } from '@/pages/HomePage'
import { LoginPage } from '@/pages/LoginPage'
import { NotFoundPage } from '@/pages/NotFoundPage'
import { SessionPage } from '@/pages/SessionPage'
import { SettingsPage } from '@/pages/settings/SettingsPage'
import { SettingsSection } from '@/pages/settings/SettingsSection'

// 未登录一律去登录页；已登录访问登录页则回工作台。登录态在启动时已从宿主取好，这里不会是 unknown。
function RequireAuth({ children }: { children: ReactNode }) {
  const status = useAuth((s) => s.status)
  const location = useLocation()
  if (status !== 'authenticated') return <Navigate to="/login" replace state={{ from: location.pathname }} />
  return children
}

// 已登录时进登录页会被弹回工作台；带 ?add=1 是"添加账号"，允许进入
function GuestOnly({ children }: { children: ReactNode }) {
  const status = useAuth((s) => s.status)
  const { search } = useLocation()
  const adding = new URLSearchParams(search).has('add')
  if (status === 'authenticated' && !adding) return <Navigate to="/" replace />
  return children
}

// 桌面壳经 app:// 标准协议加载，浏览器版按根路径部署，两边都是标准 history 路由。
export const router = createBrowserRouter([
  {
    path: '/login',
    element: (
      <GuestOnly>
        <LoginPage />
      </GuestOnly>
    ),
  },
  {
    path: '/',
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    children: [
      { index: true, element: <HomePage /> },
      { path: 'sessions/:id', element: <SessionPage /> },
      {
        path: 'settings',
        element: <SettingsPage />,
        children: [
          { index: true, element: <Navigate to="/settings/account" replace /> },
          { path: ':section', element: <SettingsSection /> },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
])
