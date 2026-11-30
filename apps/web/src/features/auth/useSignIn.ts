/**
 * [INPUT]: 依赖账号投影、宿主登录动作、当前窗口词表和通知。
 * [OUTPUT]: 提供登录、切换账号、按请求取消、当前进度词条及临时授权链接。页面直接读取错误文案，持续显示的通知按原因和当前语言取词。
 * [POS]: 登录页、侧栏与设置共用请求状态。浏览器授权回原账号时提示如何改选；按当前语言展示结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { LoginRequest, ServerConfig } from '@monkeyai/host-bridge'
import { ErrorCode, errorCode } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'
import { friendlyError } from '@/shared/errors'

/**
 * switched：当前账号换了，整棵树会按新账号重建，调用方通常只需要把路由带回工作台。
 * same：登录完成但仍是当前账号，界面不会重建，调用方必须自己给反馈，
 *       否则看起来像点了没生效。
 * cancelled：用户点了取消或被新的登录顶掉，不算错误。
 */
export type SignInResult = 'switched' | 'same' | 'failed' | 'cancelled'

export function signInErrorText(reason: unknown, translate: Parameters<typeof friendlyError>[1]): string {
  return friendlyError(reason, translate) || translate('login.failed')
}

/** 登录提交的公共状态：等待浏览器、错误文案、取消。登录页和设置里的添加账号共用。 */
export function useSignIn() {
  const { t, i18n } = useTranslation()
  const [phase, setPhase] = useState<'idle' | 'active' | 'cancelling'>('idle')
  const [failure, setFailure] = useState<{ reason: unknown } | null>(null)
  const [authorizeUrl, setAuthorizeUrl] = useState<string | null>(null)
  const active = useRef<{ requestId: string; cancelling: boolean } | null>(null)

  useEffect(() => () => {
    const attempt = active.current
    active.current = null
    if (attempt && !attempt.cancelling) void useAuth.getState().cancelLogin(attempt.requestId)
  }, [])

  const run = useCallback(async (action: (request: LoginRequest) => Promise<unknown>): Promise<SignInResult> => {
    if (active.current) return 'cancelled'
    const attempt = { requestId: crypto.randomUUID(), cancelling: false }
    active.current = attempt
    const before = useAuth.getState().account
    setPhase('active')
    setFailure(null)
    setAuthorizeUrl(null)
    try {
      await action({
        requestId: attempt.requestId,
        onAuthorize: url => {
          if (active.current !== attempt) return
          setAuthorizeUrl(url)
        },
      })
      const after = useAuth.getState().account
      return after?.id === before?.id && after?.server.url === before?.server.url ? 'same' : 'switched'
    } catch (err) {
      // 用户自己点的取消和被新登录顶掉都由宿主以 login_cancelled 错误码告知，不算错误
      if (errorCode(err) === ErrorCode.loginCancelled) return 'cancelled'
      if (active.current === attempt) setFailure({ reason: err })
      return 'failed'
    } finally {
      if (active.current === attempt) {
        active.current = null
        setAuthorizeUrl(null)
        setPhase('idle')
      }
    }
  }, [])

  const progressKeys = { idle: 'login.button', active: authorizeUrl ? 'login.busy' : 'login.preparing', cancelling: 'login.cancelling' } as const
  return {
    busy: phase !== 'idle',
    progressKey: progressKeys[phase],
    cancelling: phase === 'cancelling',
    failure,
    error: failure ? signInErrorText(failure.reason, t) : null,
    authorizeUrl: phase === 'active' ? authorizeUrl : null,
    /** 登录到指定服务器：宿主开系统浏览器，成功后该账号成为当前账号 */
    signIn: useCallback((server: ServerConfig) => run(request => useAuth.getState().login(server, request)), [run]),
    /** 切到本机已有账号；没有凭证的账号由宿主自动重新走一遍浏览器登录 */
    switchTo: useCallback(async (id: string) => {
      const previousId = useAuth.getState().account?.id
      const result = await run(request => useAuth.getState().switchAccount(id, request))
      if (result === 'same' && previousId && previousId !== id) toast.info(i18n.t('settings.account.sameAfterLogin'))
      return result
    }, [run, i18n]),
    cancel: useCallback(() => {
      const attempt = active.current
      if (!attempt || attempt.cancelling) return
      attempt.cancelling = true
      setPhase('cancelling')
      void useAuth.getState().cancelLogin(attempt.requestId).catch(() => {
        if (active.current !== attempt) return
        attempt.cancelling = false
        setPhase('active')
        toast.error(i18n.t('login.cancelFailed'))
      })
    }, [i18n]),
  }
}
