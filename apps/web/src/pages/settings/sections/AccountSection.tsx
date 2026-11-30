/**
 * [INPUT]: 依赖账号与品牌状态、登录流程、退出弹窗开关、身份打码偏好及账号选择组件。
 * [OUTPUT]: 提供账号设置页面和当前账号的统一重新登录入口；重新登录可复制授权链接，退出等待与失败恢复由 LogoutDialog 承担，账号值和登录错误保留选择复制；打码开关写入偏好。
 * [POS]: 组合当前身份、团队名称与本机账号操作。移除确认按选定账号和本次勾选显示数据去向。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import type { AccountSummary, RemoveAccountOptions } from '@monkeyai/host-bridge'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@monkeyai/ui/components/alert-dialog'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { useAuth } from '@/entities/account/store'
import { useBranding } from '@/entities/branding/useBranding'
import { AccountConfirmationIdentity, AccountPicker } from '@/features/auth/AccountPicker'
import { openReauthentication } from '@/features/auth/account-recovery'
import { useSignIn } from '@/features/auth/useSignIn'
import { LoginProgress } from '@/features/auth/LoginProgress'
import { useLogoutDialog } from '@/features/auth/logout-dialog'
import { notifyError } from '@/shared/notify-error'
import { usePrefs } from '@/shared/prefs/store'

type Confirming = { kind: 'switch'; account: AccountSummary } | { kind: 'remove'; account: AccountSummary; deleteData: boolean }

/** 切换分“有凭证”和“要重新登录”，移除分当前账号和其它账号。 */
function confirmText(confirming: Confirming | null, currentId: string | undefined) {
  const prefix = 'settings.account.'
  if (confirming?.kind === 'remove') {
    return {
      title: `${prefix}removeTitle`,
      description: `${prefix}${confirming.account.id === currentId ? 'removeCurrentDesc' : 'removeDesc'}`,
      action: confirming.deleteData ? `${prefix}removeWithData` : `${prefix}remove`,
    }
  }
  const relogin = confirming !== null && !confirming.account.loggedIn
  return {
    title: `${prefix}${relogin ? 'reLoginTitle' : 'switchTitle'}`,
    description: `${prefix}${relogin ? 'reLoginDesc' : 'switchDesc'}`,
    action: `${prefix}${relogin ? 'reLogin' : 'switch'}`,
  }
}

// 账号中心：当前身份、本机账号列表、切换、移除。
// 添加账号交给登录页（/login?add=1）：那边同样列着本机账号，也能直接返回这里。
// 切换留在这里就地完成——账号真的换了，Authed 会按新账号重建整棵树，URL 上的 ?settings=account
// 让设置停在这一页，新账号在列表里标着"当前"。
export function AccountSection() {
  const { t, i18n } = useTranslation()
  const { workspaceName } = useBranding()
  const navigate = useNavigate()
  const account = useAuth((s) => s.account)
  const accounts = useAuth((s) => s.accounts)
  const removeAccount = useAuth((s) => s.removeAccount)
  const signIn = useSignIn()
  const [pending, setPending] = useState<string | null>(null)
  // 换账号和移除账号都要先问一句：一个会中断当前账号正在跑的东西，一个会把账号从本机摘掉
  const [confirming, setConfirming] = useState<Confirming | null>(null)
  const [confirmationOpen, setConfirmationOpen] = useState(false)
  const ask = (next: Confirming) => {
    setConfirming(next)
    setConfirmationOpen(true)
  }
  const setLogoutOpen = useLogoutDialog(s => s.setOpen)
  const hideIdentity = usePrefs(s => s.hideIdentity)
  const updatePrefs = usePrefs(s => s.update)
  const confirmation = confirmText(confirming, account?.id)
  // 移除账号可能在凭据撤销或目录删除时失败，交给统一错误通知。
  const report = (err: unknown) => notifyError(err, i18n.t('settings.account.actionFailed'))

  const pick = (target: AccountSummary) => {
    setPending(target.id)
    void signIn.switchTo(target.id).then((result) => {
      setPending(null)
      // 换了账号就把路由带回工作台：原来的会话属于上一个账号，留在 /sessions/:id 会是一个不存在的会话。
      if (result === 'switched') void navigate({ pathname: '/', search: '?settings=account' }, { replace: true })
    })
  }

  const remove = (target: AccountSummary, options: RemoveAccountOptions) => {
    removeAccount(target.id, options)
      .then(() => {
        if (target.id === account?.id) void navigate('/login', { replace: true })
      })
      .catch(report)
  }

  return (
    <div className="flex min-w-0 flex-col gap-8">
      <section className="flex flex-col gap-3">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-8 gap-y-3 text-sm">
          <dt className="text-muted-foreground">{t('settings.account.user')}</dt>
          <dd className="min-w-0 break-words select-text"><bdi>{account?.user.name ?? t('settings.account.notLoggedIn')}</bdi></dd>
          {workspaceName && <>
            <dt className="text-muted-foreground">{t('branding.team')}</dt>
            <dd className="min-w-0 break-words select-text">{workspaceName}</dd>
          </>}
          <dt className="text-muted-foreground">{t('settings.account.server')}</dt>
          <dd>
            {account ? (
              <>
                <span>{t(account.server.kind === 'official' ? 'login.official' : 'login.private')}</span>
                <bdi dir="ltr" className="ms-2 break-all text-muted-foreground select-text">{account.server.url}</bdi>
              </>
            ) : (
              '-'
            )}
          </dd>
        </dl>
        <label className="flex cursor-pointer items-start gap-2 text-sm select-none">
          <Checkbox className="mt-0.5" checked={hideIdentity} onCheckedChange={(checked) => updatePrefs({ hideIdentity: checked === true })} />
          <span>
            <span className="block">{t('nav.hideIdentity')}</span>
            <span className="mt-1 block text-xs text-muted-foreground">{t('settings.account.hideIdentityHint')}</span>
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          {account && <Button variant="outline" size="sm" disabled={signIn.busy} onClick={() => openReauthentication(account.id)}>{t('settings.account.reLogin')}</Button>}
          <Button
            variant="outline"
            size="sm"
            disabled={signIn.busy}
            onClick={() => setLogoutOpen(true)}
          >
            {t('nav.logout')}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.account.accounts')}</h3>
        <p className="text-xs text-muted-foreground">{t('settings.account.accountsHint')}</p>
        <AccountPicker
          accounts={accounts}
          currentId={account?.id ?? null}
          onPick={(a) => ask({ kind: 'switch', account: a })}
          busyId={pending}
          disabled={signIn.busy}
          action={(a) => (
            <Button variant="ghost" size="sm" className="text-destructive" disabled={signIn.busy} onClick={() => ask({ kind: 'remove', account: a, deleteData: false })}>
              {t('settings.account.remove')}
            </Button>
          )}
        />
        {signIn.busy ? (
          // 切到没有凭证的账号也会开浏览器，要能看到在等什么、能取消
          <div className="flex flex-col gap-1">
            <p className="text-sm">{t(signIn.progressKey)}</p>
            {!signIn.cancelling && <LoginProgress url={signIn.authorizeUrl} onCancel={signIn.cancel} />}
          </div>
        ) : (
          <div>
            <Button variant="outline" size="sm" onClick={() => void navigate('/login?add=1')}>
              {t('nav.addAccount')}
            </Button>
            {signIn.error && <p className="mt-2 text-xs break-all text-destructive select-text">{signIn.error}</p>}
          </div>
        )}
      </section>

      {/*
        两个都是点下去就回不来的操作，共用一个确认框：
        切换会停掉当前账号的运行时和终端（见 main 的 syncRuntimeToAccount / retainAccount），正在跑的任务就断了；
        移除把账号和凭证从本机摘掉，勾选“同时删除本机数据”时才把 profile 整个删掉（会话、工作区、技能包、内嵌浏览器数据）。
      */}
      <AlertDialog open={confirmationOpen} onOpenChange={setConfirmationOpen} onOpenChangeComplete={open => { if (!open) setConfirming(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(confirmation.title, { name: confirming?.account.user.name ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription render={<div />} className="space-y-2">
              {confirming && <AccountConfirmationIdentity account={confirming.account} />}
              <p>{t(confirmation.description)}</p>
              {confirming?.kind === 'remove' && <p aria-live="polite">
                {t(confirming.deleteData ? 'settings.account.removeDataDeleted' : 'settings.account.removeDataKept')}
              </p>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirming?.kind === 'remove' && (
            <label className="flex cursor-pointer items-start gap-2 text-sm select-none">
              <Checkbox className="mt-0.5" checked={confirming.deleteData} onCheckedChange={(checked) => setConfirming({ ...confirming, deleteData: checked === true })} />
              {t('settings.account.removeDataOption')}
            </label>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className="h-auto min-h-9 max-w-full whitespace-normal py-1.5"
              variant={confirming?.kind === 'remove' ? 'destructive' : 'default'}
              onClick={() => {
                const target = confirming
                if (!confirmationOpen || !target) return
                setConfirmationOpen(false)
                if (target.kind === 'remove') remove(target.account, { deleteData: target.deleteData })
                else pick(target.account)
              }}
            >
              {t(confirmation.action)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
