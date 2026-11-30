/**
 * [INPUT]: 订阅账号交接、会话连接和项目状态。
 * [OUTPUT]: 提供 AccountWorkspace，按账号身份挂载工作台，交接失败时提供重试与改选账号入口。
 * [POS]: 已登录工作台的连接边界。独立知识库由路由直接挂载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, Fragment, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/entities/account/store'
import { useSessions } from '@/features/sessions/store'
import { useProjects } from '@/features/projects/store'

export function AccountWorkspace({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const id = useAuth(s => s.account?.id), url = useAuth(s => s.account?.server.url)
  const handoff = useAuth(s => s.handoff)
  const [connected, setConnected] = useState(0)
  const failed = useSessions(s => Boolean(s.connectError && s.notificationScope?.accountId === id && s.notificationScope?.serverUrl === url))
  useEffect(() => {
    const store = useSessions.getState()
    store.reset()
    useProjects.getState().reset()
    const off = useSessions.subscribe(s => {
      if (s.ready && s.notificationScope?.accountId === id && s.notificationScope?.serverUrl === url
        && useAuth.getState().handoff === handoff) setConnected(handoff)
    })
    void store.init(id && url ? { accountId: id, serverUrl: url } : undefined)
    return () => { off(); store.reset(); useProjects.getState().reset() }
  }, [id, url, handoff])

  if (connected !== handoff) return (
    <main className="app-viewport flex flex-col items-center justify-center gap-3 bg-background text-sm text-foreground">
      <p role="status">{t(failed ? 'settings.account.handoffRetry' : 'settings.account.handoffPending')}</p>
      {failed && <div className="flex gap-4">
        <button type="button" onClick={() => void useSessions.getState().retryConnect()}>{t('session.retry')}</button>
        <Link to="/login?add=1">{t('nav.switchAccount')}</Link>
      </div>}
    </main>
  )
  return <Fragment key={`${id}:${url}`}>{children}</Fragment>
}
