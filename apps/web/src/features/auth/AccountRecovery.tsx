/**
 * [INPUT]: 依赖组合根注入的配置订阅与同步、账号恢复快照、执行设备归属、浏览器授权和全局通知。
 * [OUTPUT]: 后台同步、前台失败与浏览器授权共用一条可操作通知。同账号授权后重读目录，切账号后返回首页。
 * [POS]: 已登录工作台的恢复入口；通知位置由全局 Toaster 决定，远程设备在其宿主恢复授权。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { useAuth } from '@/entities/account/store'
import { host, windowTarget } from '@/services/host'
import { errorMessage } from '@/shared/errors'
import { handleAccountErrors } from '@/shared/notify-error'
import { LoginProgress } from './LoginProgress'
import { useSignIn } from './useSignIn'
import { accountErrorAction, handleReauthentication, openReauthentication, recoveryAction, type RecoveryAction, type RecoveryConfig } from './account-recovery'

interface RecoverySettings {
  getState(): { config: RecoveryConfig | null; syncNow(): Promise<void> }
  subscribe(listener: (state: { config: RecoveryConfig | null }) => void): () => void
}

export function AccountRecovery({ settings }: { settings: RecoverySettings }) {
  const { t } = useTranslation()
  const accountId = useAuth(s => s.account?.id)
  const navigate = useNavigate()
  const { signIn, busy, cancel, authorizeUrl, error } = useSignIn()
  const lastLogin = useRef<{ accountId: string; onRecovered?: () => void } | null>(null)
  const id = `account-recovery:${accountId}`

  useEffect(() => {
    if (!accountId || lastLogin.current?.accountId !== accountId) return
    if (busy) {
      toast.loading(t(authorizeUrl ? 'login.busy' : 'login.preparing'), {
        id, duration: Infinity, action: undefined, dismissible: false, closeButton: false,
        description: <LoginProgress url={authorizeUrl} onCancel={cancel} />,
      })
    } else if (error) {
      toast.error(error, { id, description: undefined, duration: Infinity, dismissible: true, closeButton: true,
        action: { label: t('settings.account.reLogin'), onClick: event => { event.preventDefault(); openReauthentication(accountId, lastLogin.current?.onRecovered) } } })
    }
  }, [accountId, id, busy, authorizeUrl, cancel, error, t])

  useLayoutEffect(() => {
    if (!accountId) return
    const signInAgain = () => openReauthentication(accountId)
    const localLogin = host.kind === 'electron' && windowTarget()?.transport !== 'relay'
    let active = true
    let pendingRetry: object | undefined
    let authorizing = false
    let snapshotAction = recoveryAction(settings.getState().config)
    function show(action: RecoveryAction, detail?: string) {
      const needsLogin = localLogin && action === 'sign_in'
      const title = t(action === 'retry' ? 'settings.recovery.retryHint' : localLogin ? 'settings.recovery.expired' : 'settings.recovery.deviceExpired')
      toast.error(title, {
        id, duration: Infinity, description: detail, dismissible: true, closeButton: true,
        action: { label: t(needsLogin ? 'settings.account.reLogin' : 'settings.recovery.retry'), onClick(event) {
          event.preventDefault()
          if (!active) return
          if (needsLogin) signInAgain()
          else void retry()
        } },
      })
    }
    async function retry() {
      if (!active || pendingRetry) return
      const attempt = {}
      pendingRetry = attempt
      toast.loading(t('settings.recovery.retrying'), { id, description: undefined, action: undefined, duration: Infinity })
      try {
        await settings.getState().syncNow()
        if (!active || pendingRetry !== attempt) return
        if (snapshotAction) show(snapshotAction)
        else toast.dismiss(id)
      } catch (error) {
        if (!active || pendingRetry !== attempt) return
        const message = errorMessage(error)
        const cause = accountErrorAction(settings.getState().config, message)
        const action = cause ?? snapshotAction
        if (action) show(action, cause === 'retry' ? t('settings.recovery.stillUnavailable') : cause ? undefined : message)
        else toast.error(message, { id, action: undefined, description: undefined, duration: 8000 })
      } finally { if (pendingRetry === attempt) pendingRetry = undefined }
    }

    if (snapshotAction) show(snapshotAction)
    const unsubscribe = settings.subscribe(({ config }) => {
      const next = recoveryAction(config)
      if (snapshotAction === next) return
      snapshotAction = next
      if (authorizing) return
      if (next) show(next)
      else toast.dismiss(id)
    })
    const stopReporting = handleAccountErrors((message, owner) => {
      if (owner && owner !== accountId) return false
      const action = accountErrorAction(settings.getState().config, message)
      if (!action) return false
      if (!pendingRetry && !authorizing) show(action)
      return true
    })
    const stopLogin = handleReauthentication(async (owner, onRecovered) => {
      const current = useAuth.getState().account
      if (!current || owner !== accountId || current.id !== owner || authorizing) return
      if (!localLogin) { show('sign_in'); return }
      // 旧的连接重试可能迟于授权返回，只接受授权后发起的刷新。
      pendingRetry = undefined
      authorizing = true
      lastLogin.current = { accountId: owner, onRecovered }
      const result = await signIn(current.server)
      authorizing = false
      if (result === 'switched') { void navigate('/', { replace: true }); return }
      if (!active || result === 'failed') return
      lastLogin.current = null
      if (result === 'cancelled') {
        if (snapshotAction) show(snapshotAction)
        else toast.dismiss(id)
        return
      }
      onRecovered?.()
      void retry()
    })
    return () => {
      active = false
      unsubscribe()
      stopReporting()
      toast.dismiss(id)
      stopLogin()
    }
  }, [accountId, id, navigate, settings, signIn, t])

  return null
}
