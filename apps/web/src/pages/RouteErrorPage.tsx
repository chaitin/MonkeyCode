/**
 * [INPUT]: 依赖 React Router 的路由错误、共享错误文案与按钮。
 * [OUTPUT]: 提供 RouteErrorPage 与 describeRouteError，展示错误并提供首页和刷新入口。
 * [POS]: pages 的路由错误边界内容；子路由失败时由 AppShell 保留侧栏和会话外框。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { isRouteErrorResponse, Link, useRouteError } from 'react-router'
import { Button } from '@monkeyai/ui/components/button'
import { errorMessage } from '@/shared/errors'

// 路由级错误页：页面渲染抛错时由 react-router 的 errorElement 挂载，代替白屏。
// 挂在 AppShell 子路由上时侧栏保留，挂在根路由上时整页替换。

export function describeRouteError(error: unknown): string {
  if (isRouteErrorResponse(error)) return `${error.status} ${error.statusText}`.trim()
  return errorMessage(error)
}

export function RouteErrorPage() {
  const { t } = useTranslation()
  const error = useRouteError()
  return (
    <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 px-6 text-muted-foreground">
      <p className="text-sm font-medium text-foreground">{t('routeError.title')}</p>
      <p className="max-w-lg text-center text-xs break-all">{describeRouteError(error)}</p>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" render={<Link to="/" />}>
          {t('routeError.home')}
        </Button>
        <Button size="sm" onClick={() => location.reload()}>
          {t('routeError.reload')}
        </Button>
      </div>
    </div>
  )
}
