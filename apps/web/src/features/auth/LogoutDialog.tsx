/**
 * [INPUT]: 依赖退出弹窗开关、账号退出动作、路由、统一错误通知与共享确认框和加载图标。
 * [OUTPUT]: 提供 LogoutDialog；确认后保持等待与焦点，失败时按当前窗口语言显示错误标题并允许重试。
 * [POS]: 挂在 AppShell 的退出交互；侧栏或设置卸载不丢失等待反馈，宿主收尾完成后回到登录页。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@monkeyai/ui/components/alert-dialog'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useAuth } from '@/entities/account/store'
import { notifyError } from '@/shared/notify-error'
import { useLogoutDialog } from './logout-dialog'

export function LogoutDialog() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const open = useLogoutDialog(state => state.open)
  const setOpen = useLogoutDialog(state => state.setOpen)
  const logout = useAuth(state => state.logout)
  const content = useRef<HTMLDivElement>(null)
  const sending = useRef(false)
  const [busy, setBusy] = useState(false)
  // 离开工作台后清除确认，避免下次登录沿用旧弹窗。
  useEffect(() => () => setOpen(false), [setOpen])

  const submit = async () => {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    // 两个按钮即将禁用，把焦点留在弹窗，避免 Tab 落入不可见的焦点守卫。
    content.current?.focus({ preventScroll: true })
    try {
      await logout()
      setOpen(false)
      await navigate('/login', { replace: true })
    } catch (error) {
      notifyError(error, i18n.t('settings.account.actionFailed'))
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  return <AlertDialog open={open} onOpenChange={(next, event) => {
    // 退出已经交给宿主，关闭弹窗不能取消收尾。
    if (sending.current) event.cancel()
    else setOpen(next)
  }}>
    <AlertDialogContent ref={content}>
      <AlertDialogHeader>
        <AlertDialogTitle>{t(busy ? 'settings.account.loggingOut' : 'settings.account.logoutTitle')}</AlertDialogTitle>
        <AlertDialogDescription aria-live="polite">{t(busy ? 'settings.account.logoutPending' : 'settings.account.logoutDesc')}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={busy}>{t('common.cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={busy} aria-busy={busy} onClick={() => { void submit() }}>
          {busy && <Spinner aria-hidden="true" />}
          {t(busy ? 'settings.account.loggingOut' : 'nav.logout')}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
