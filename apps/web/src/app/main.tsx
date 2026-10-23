/**
 * [INPUT]: 依赖宿主账号与偏好、窗口标题栏布局、语言资源、路由和全局 Provider。
 * [OUTPUT]: 挂载 Web 界面，并提供 renderStartupFailure 展示启动失败与重试入口。浮雕外观在共享样式之后引入。挂载前接上全选区域。
 * [POS]: app 启动入口；先保留原生按钮空间并接线状态，再读取宿主数据、初始化语言和渲染页面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// DOM provider 支持导航入口的 flushSync，避免切换被流式外部 store 更新反复抢占。
import { RouterProvider } from 'react-router/dom'
import { composeStores } from './compose'
import { Providers } from './providers'
import { router } from './router'
import { useAuth } from '@/entities/account/store'
import { errorMessage } from '@/shared/errors'
import { initI18n } from '@/shared/i18n'
import { defaultBranding } from '@monkeyai/host-bridge'
import { OhosTitlebar } from './ohos-titlebar'
import { usePrefs } from '@/shared/prefs/store'
import { host, initializeWindowTarget } from '@/services/host'
import { applyWindowChrome } from './window-chrome'
import { installSelectScope } from '@/shared/select-scope'
import './styles.css'
import './emboss.css'

installSelectScope()

const container = () => document.getElementById('root')!

applyWindowChrome(host)

// feature 之间的联动在组合根接线，必须先于任何 ACP 事件到达
composeStores()

// 启动顺序：先从宿主取偏好（主题、语言）和登录态，再初始化 i18n，最后挂载。
// 这样首帧不会闪默认语言，路由守卫也不需要处理"未知"状态。
async function bootstrap(): Promise<void> {
  await Promise.all([usePrefs.getState().hydrate(), useAuth.getState().hydrate(), initializeWindowTarget()])
  await initI18n(usePrefs.getState().locale)
  // 挂载前就按语言给默认标题：AppShell 之外的路由（媒体项目页）不设标题；登录页和工作台之后再用服务器品牌覆盖
  document.title = defaultBranding(usePrefs.getState().locale).productName
  createRoot(container(), {
    // 边界接住的错误只记录；漏到根上的错误 React 会卸载整棵树，同样只能记录，页面由路由的 errorElement 兜底。
    onCaughtError: (error, info) => console.error('[web] render error caught by boundary', error, info.componentStack),
    onUncaughtError: (error, info) => console.error('[web] uncaught render error', error, info.componentStack),
  }).render(
    <StrictMode>
      {/* 桌面端的页面标题条，红绿灯或原生按钮叠在它上面；浏览器里高度为 0。
          OpenHarmony 没有系统标题栏，由 OhosTitlebar 自绘拖动区与三键。 */}
      <OhosTitlebar />
      <Providers>
        <RouterProvider router={router} />
      </Providers>
    </StrictMode>,
  )
}

// 宿主 IPC 或 i18n 初始化失败时没有任何界面可用，这里不依赖 i18n，直接给一个双语的最小错误页。
export function renderStartupFailure(error: unknown): void {
  const message = errorMessage(error)
  console.error('[web] startup failed', error)
  document.title = '百智办公 / MonkeyAI'
  createRoot(container()).render(
    <main role="alert" className="flex h-dvh flex-col items-center justify-center gap-3 px-6 text-muted-foreground">
      <p className="text-sm font-medium text-foreground">百智办公无法启动 / MonkeyAI failed to start</p>
      <p className="max-w-lg text-center text-xs break-all">{message}</p>
      <button type="button" className="rounded-md border px-3 py-1.5 text-sm text-foreground" onClick={() => location.reload()}>
        重新加载 / Reload
      </button>
    </main>,
  )
}

bootstrap().catch(renderStartupFailure)
