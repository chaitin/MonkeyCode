/**
 * [INPUT]: 依赖账号列表、当前账号标识、身份打码规则、共享 Badge 及调用方的账号操作。
 * [OUTPUT]: 提供 AccountPicker 和 AccountConfirmationIdentity。账号确认用邮箱和完整服务器地址区分同名账号。
 * [POS]: 登录页与账号设置共用的账号列表；当前行不可切换，附加操作由调用方注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import type { AccountSummary } from '@monkeyai/host-bridge'
import { Badge } from '@monkeyai/ui/components/badge'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { accountLabel } from '@/entities/account/store'
import { maskEmail } from '@/entities/account/identity'

export function AccountConfirmationIdentity({ account, masked = false }: { account: AccountSummary; masked?: boolean }) {
  const email = account.user.email
  return <p className="flex flex-wrap gap-x-2 break-all select-text">
    {email && <bdi dir="ltr">{masked ? maskEmail(email) : email}</bdi>}
    <bdi dir="ltr">{account.server.url}</bdi>
  </p>
}

// 本机账号列表：登录页和设置的账号页共用，行长什么样由这里定死，
// 调用方只决定点一行做什么（都是切过去）、右边还挂不挂别的操作。
// 没有凭证的账号（退出登录过）单独标出来：点它会重新走一遍浏览器登录，不该让用户点了才发现。
export function AccountPicker({ accounts, currentId, onPick, action, pickLabel, busyId, disabled }: {
  accounts: AccountSummary[]
  /** 登录页没有"当前账号"，传 null */
  currentId?: string | null
  onPick: (account: AccountSummary) => void
  /** 行尾的附加操作，设置页用来放"移除" */
  action?: (account: AccountSummary) => ReactNode
  /** 整行的可访问名称，默认是设置页的"切换到…"；登录页没有当前账号，用自己的说法 */
  pickLabel?: (account: AccountSummary, name: string) => string
  busyId?: string | null
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const describe = pickLabel ?? ((a: AccountSummary, name: string) =>
    t(a.loggedIn ? 'settings.account.switchTo' : 'settings.account.reLoginAs', { name }))

  return (
    <ul className="divide-y rounded-md border">
      {accounts.map((a) => {
        const label = accountLabel(a)
        const isCurrent = a.id === currentId
        const busy = a.id === busyId
        // 当前账号那行没有可做的事，不给它安一个"切换到…"的名字
        const description = isCurrent ? undefined : describe(a, label.name)
        return (
          // 整行就是按钮，行尾操作放在按钮外面：按钮里不能再嵌按钮
          <li key={a.id} className="flex items-center gap-1 px-1.5 py-1">
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-3 rounded-sm px-1.5 py-1.5 text-start hover:bg-accent disabled:pointer-events-none"
              disabled={isCurrent || busy || disabled}
              aria-label={description}
              title={description}
              onClick={() => onPick(a)}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center gap-2">
                  <bdi className="truncate text-sm">{label.name}</bdi>
                  {isCurrent && <Badge variant="secondary">{t('settings.account.current')}</Badge>}
                  {!a.loggedIn && <Badge variant="outline">{t('settings.account.signedOut')}</Badge>}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {t(a.server.kind === 'official' ? 'login.official' : 'login.private')} · <bdi dir="ltr">{label.host}</bdi>
                </span>
              </span>
              {busy ? (
                <Spinner className="text-muted-foreground" />
              ) : (
                !isCurrent && <HugeiconsIcon icon={ArrowRight01Icon} size={16} className="shrink-0 text-muted-foreground rtl:rotate-180" />
              )}
            </button>
            {action?.(a)}
          </li>
        )
      })}
    </ul>
  )
}
