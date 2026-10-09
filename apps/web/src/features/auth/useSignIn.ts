/**
 * [INPUT]: 依赖账号投影、宿主登录动作与统一错误文案。
 * [OUTPUT]: 提供登录、切换账号和取消动作，返回明确的登录结果。
 * [POS]: 登录页与账号设置共用的异步状态；不持有服务器输入草稿。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ServerConfig } from '@monkeyai/host-bridge'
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

/** 登录提交的公共状态：等待浏览器、错误文案、取消。登录页和设置里的添加账号共用。 */
export function useSignIn() {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = useCallback(async (action: () => Promise<unknown>): Promise<SignInResult> => {
    const before = useAuth.getState().account?.id ?? null
    setBusy(true)
    setError(null)
    try {
      await action()
      return (useAuth.getState().account?.id ?? null) === before ? 'same' : 'switched'
    } catch (err) {
      // 用户自己点的取消和被新登录顶掉都由宿主以 login_cancelled 错误码告知，不算错误
      if (errorCode(err) === ErrorCode.loginCancelled) return 'cancelled'
      setError(friendlyError(err, t) || t('login.failed'))
      return 'failed'
    } finally {
      // 换了账号时组件已经随整棵树重建，这里的 set 落在已卸载的实例上，无副作用
      setBusy(false)
    }
  }, [t])

  return {
    busy,
    error,
    /** 登录到指定服务器：宿主开系统浏览器，成功后该账号成为当前账号 */
    signIn: useCallback((server: ServerConfig) => run(() => useAuth.getState().login(server)), [run]),
    /** 切到本机已有账号；没有凭证的账号由宿主自动重新走一遍浏览器登录 */
    switchTo: useCallback((id: string) => run(() => useAuth.getState().switchAccount(id)), [run]),
    cancel: useCallback(() => { void useAuth.getState().cancelLogin() }, []),
  }
}
