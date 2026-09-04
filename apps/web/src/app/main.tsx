import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router'
import { Providers } from './providers'
import { router } from './router'
import { useAuth } from '@/features/auth/store'
import { initI18n } from '@/shared/i18n'
import { usePrefs } from '@/shared/prefs/store'
import './styles.css'

// 启动顺序：先从宿主取偏好（主题、语言）和登录态，再初始化 i18n，最后挂载。
// 这样首帧不会闪默认语言，路由守卫也不需要处理"未知"状态。
async function bootstrap(): Promise<void> {
  await Promise.all([usePrefs.getState().hydrate(), useAuth.getState().hydrate()])
  await initI18n(usePrefs.getState().locale)
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Providers>
        <RouterProvider router={router} />
      </Providers>
    </StrictMode>,
  )
}

void bootstrap()
