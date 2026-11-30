/**
 * [INPUT]: 依赖组合根注入的配置订阅与同步、账号恢复快照、执行设备归属、浏览器授权和全局通知。
 * [OUTPUT]: 后台同步、前台失败与浏览器授权共用一条可操作通知。换语言时通知原位取词，同账号授权后重读目录，切账号后返回首页。
 * [POS]: 已登录工作台的恢复入口；通知位置由全局 Toaster 决定，远程设备在其宿主恢复授权。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Translation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { useAuth } from '@/entities/account/store'
import { host, windowTarget } from '@/services/host'
import { errorMessage } from '@/shared/errors'
import { handleAccountErrors } from '@/shared/notify-error'
import { LoginProgress } from './LoginProgress'
import { signInErrorText, useSignIn } from './useSignIn'
import { accountErrorAction, handleReauthentication, openReauthentication, recoveryAction, type RecoveryAction, type RecoveryConfig } from './account-recovery'

interface RecoverySettings {
  getState(): { config: RecoveryConfig | null; syncNow(): Promise<void> }
  subscribe(listener: (state: { config: RecoveryConfig | null }) => void): () => void
}

// Sonner 保存传入的节点。让文案在通知内取词，换语言时沿用原通知、事件订阅和请求。
function label(key: string, values?: Record<string, string>) {
  return <Translation>{t => t(key, values)}</Translation>
}

export function AccountRecovery({ settings }: { settings: RecoverySettings }) {
  const accountId = useAuth(s => s.account?.id)
  const navigate = useNavigate()
  const { signIn, busy, progressKey, cancelling, cancel, authorizeUrl, failure } = useSignIn()
  const lastLogin = useRef<{ accountId: string; onRecovered?: () => void } | null>(null)
  const id = `account-recovery:${accountId}`

  useEffect(() => {
    if (!accountId || lastLogin.current?.accountId !== accountId) return
    if (busy) {
      toast.loading(label(progressKey), {
        id, duration: Infinity, action: undefined, dismissible: false, closeButton: false,
        description: cancelling ? undefined : <LoginProgress url={authorizeUrl} onCancel={cancel} />,
      })
    } else if (failure) {
      toast.error(<Translation>{t => signInErrorText(failure.reason, t)}</Translation>, {
        id, description: undefined, duration: Infinity, dismissible: true, closeButton: true,
        action: {
          label: label('settings.account.reLogin'),
          onClick(event) {
            event.preventDefault()
            openReauthentication(accountId, lastLogin.current?.onRecovered)
          },
        },
      })
    }
  }, [accountId, id, busy, progressKey, cancelling, authorizeUrl, cancel, failure])

  useLayoutEffect(() => {
    if (!accountId) return
    const signInAgain = () => openReauthentication(accountId)
    const target = windowTarget()
    const localLogin = host.kind === 'electron' && target?.transport !== 'relay'
    let active = true
    let pendingRetry: object | undefined
    let authorizing = false
    let snapshotAction = recoveryAction(settings.getState().config)
    function show(action: RecoveryAction, detail?: ReactNode) {
      const needsLogin = localLogin && action === 'sign_in'
      let title = label('settings.recovery.retryHint')
      if (needsLogin) title = label('settings.recovery.expired')
      else if (action === 'sign_in') {
        title = target?.name
          ? label('settings.recovery.deviceExpiredNamed', { deviceName: '\u2068' + target.name + '\u2069' })
          : label('settings.recovery.deviceExpired')
      }
      toast.error(title, {
        id, duration: Infinity, description: detail, dismissible: true, closeButton: true,
        action: { label: label(needsLogin ? 'settings.account.reLogin' : 'settings.recovery.retry'), onClick(event) {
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
      toast.loading(label('settings.recovery.retrying'), { id, description: undefined, action: undefined, duration: Infinity })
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
        const diagnostic = <bdi className="select-text">{message}</bdi>
        if (action) show(action, cause === 'retry' ? label('settings.recovery.stillUnavailable') : cause ? undefined : diagnostic)
        else toast.error(label('settings.recovery.retryFailed'), {
          id, action: undefined, description: diagnostic, duration: 8000, dismissible: true, closeButton: true,
        })
      } finally { if (pendingRetry === attempt) pendingRetry = undefined }
    }

    if (snapshotAction) show(snapshotAction)
    const unsubscribe = settings.subscribe(({ config }) => {
      const next = recoveryAction(config)
      if (snapshotAction === next) return
      snapshotAction = next
      if (authorizing || pendingRetry) return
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
  }, [accountId, id, navigate, settings, signIn])

  return null
}
