/**
 * [INPUT]: 依赖当前账号与本机账号列表、账号头像、登录流程及退出弹窗开关、设置 / 主题 / 积分 / 反馈 / 更新入口、积分概览、外观偏好、宿主外链、官网地址。
 * [OUTPUT]: 提供侧栏账号行与加宽的账户卡片；打开时读取积分，余额和额度点进积分页；主题悬停列出浅色、深色、冰川蓝、磨砂灰和跟随系统，点选后按设置页同一套圆形揭开写入偏好；切换先确认，退出交给 LogoutDialog。
 * [POS]: 侧栏底部唯一的常驻区块，和顶部品牌区对称：上面是产品，下面是人；收起态只剩头像，卡片不重复名字和邮箱。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { AccountSummary } from '@monkeyai/host-bridge'
import type { CreditAmount } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, Comment01Icon, Globe02Icon, LinkSquare01Icon, Logout01Icon, PaintBoardIcon, Settings02Icon, UserIcon, UserSwitchIcon } from '@hugeicons/core-free-icons'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@monkeyai/ui/components/alert-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@monkeyai/ui/components/sidebar'
import { cn } from '@monkeyai/ui/lib/utils'
import { AccountAvatar } from '@/entities/account/AccountAvatar'
import { maskEmail, maskName, useIdentityMasked } from '@/entities/account/identity'
import { accountLabel, useAuth } from '@/entities/account/store'
import { useSignIn } from '@/features/auth/useSignIn'
import { useLogoutDialog } from '@/features/auth/logout-dialog'
import { creditStatus, formatCreditBalance, formatCredits } from '@/features/billing/format'
import { useBilling } from '@/features/billing/store'
import { useFeedbackDialog } from '@/features/feedback/dialog-store'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { UpdateAction } from '@/features/updates/UpdateAction'
import { UpdateBadge } from '@/features/updates/UpdateBadge'
import { updateIndicator } from '@/features/updates/indicator'
import { useUpdateStatus } from '@/features/updates/useUpdateStatus'
import { host } from '@/services/host'
import { WEBSITE_URL, websiteUrl } from '@/shared/links'
import { usePrefs, type Theme } from '@/shared/prefs/store'
import { revealTheme, themeRevealOrigin } from '@/shared/theme/theme-transition'
import { notifyError } from '@/shared/notify-error'

const ACCOUNT_THEMES: Theme[] = ['light', 'dark', 'century-blue', 'textured-gray', 'system']

function creditFigure(value: CreditAmount, locale: string) {
  const parts = formatCreditBalance(value, locale)
  return parts.comparison + parts.integer + parts.fraction
}

// 更新统一收在账号菜单，头像红点提示新版本；右端齿轮直达设置。
export function SidebarUserMenu() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const account = useAuth((s) => s.account)
  const accounts = useAuth((s) => s.accounts)
  const signIn = useSignIn()
  const { isOpen: settingsOpen, show: openSettings } = useSettingsDialog()
  const showFeedback = useFeedbackDialog((s) => s.show)
  const { status: updateStatus, check: checkForUpdates } = useUpdateStatus()
  const update = updateIndicator(updateStatus)
  const [menuOpen, setMenuOpen] = useState(false)
  // 切换要先问一句：当前账号正在跑的任务会断、终端会关（见设置页账号分区的同一个确认框）
  const [switching, setSwitching] = useState<AccountSummary | null>(null)
  const setLogoutOpen = useLogoutDialog(s => s.setOpen)
  const overview = useBilling(s => s.overview)
  const overviewIssue = useBilling(s => s.overviewIssue)
  const overviewLoading = useBilling(s => s.overviewLoading)
  const refreshOverview = useBilling(s => s.refreshOverview)
  const theme = usePrefs((s) => s.theme)
  const updatePrefs = usePrefs((s) => s.update)

  // 打码：偏好里勾了「隐藏名字和邮箱」，或者反馈正在截图；名字留首字、邮箱留首字和域名、头像换成默认头像，切换账号的列表和确认框同样处理
  const masked = useIdentityMasked()
  const displayName = (value: string) => (masked ? maskName(value) : value)
  const name = account ? displayName(account.user.name) : t('settings.account.notLoggedIn')
  const label = account ? accountLabel(account) : null
  // 第二行是账号标识：邮箱，没有邮箱就给服务器域名。团队名顶部品牌区已经有了，这里不重复
  const email = account?.user.email ?? ''
  const detail = email ? (masked ? maskEmail(email) : email) : label?.host || ''
  const others = accounts.filter((a) => a.id !== account?.id)
  // 不支持或无权查看时不画 0。打开卡片才去取，不在侧栏上轮询。
  const billingHidden = overviewIssue === 'unsupported' || overviewIssue === 'forbidden'
  const billingPending = menuOpen && !overview && !overviewIssue
  const showBilling = !billingHidden && Boolean(overview || overviewIssue || billingPending)
  const urgent = overview ? creditStatus(overview) === 'low' || creditStatus(overview) === 'insufficient' : false
  const billingNote = !overview && (billingPending || overviewLoading)
    ? t('billing.loading')
    : overviewIssue && !overview
      ? t(`billing.errors.${overviewIssue}`)
      : null

  const openLink = (url: string) => () => void host.openExternal(url).catch((err: unknown) => notifyError(err))
  const openBilling = () => {
    setMenuOpen(false)
    openSettings('billing')
  }
  const confirmSwitch = () => {
    const target = switching
    setSwitching(null)
    if (!target) return
    void signIn.switchTo(target.id).then((result) => {
      // 换了账号就把路由带回工作台：原来的会话属于上一个账号，留在 /sessions/:id 会是一个不存在的会话
      if (result === 'switched') void navigate('/', { replace: true })
    })
  }
  // 登录流程的错误文案在 hook 里，这里没有设置页那块常驻的错误区域，用通知顶上
  useEffect(() => { if (signIn.error) toast.error(signIn.error) }, [signIn.error])
  useEffect(() => { if (menuOpen) void refreshOverview(false) }, [menuOpen, refreshOverview])

  return (
    <SidebarMenu>
      <SidebarMenuItem className="sidebar-user" data-menu-open={menuOpen || undefined}>
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger render={<SidebarMenuButton size="lg" className="sidebar-user-button" aria-label={update ? `${t('nav.accountMenu')} · ${t('settings.updates.available', { version: update.version })}` : t('nav.accountMenu')} title={detail || undefined} />}>
            <span className="relative shrink-0">
              <AccountAvatar user={masked ? null : account?.user} className="sidebar-user-avatar" aria-hidden="true" />
              <UpdateBadge status={updateStatus} className="absolute top-0 right-0 ring-2 ring-sidebar" />
            </span>
            <span className="sidebar-user-text">
              <span className="sidebar-user-name">{name}</span>
              {detail && <span className="sidebar-user-sub">{detail}</span>}
            </span>
          </DropdownMenuTrigger>
          {/* 卡片比这一行宽，正下方已经是名字和邮箱，所以不再带一遍头部。 */}
          <DropdownMenuContent side="top" align="start" sideOffset={8} className="sidebar-popup sidebar-account-card">
            {showBilling && (
              <div className="sidebar-account-status">
                {overview ? (
                  <DropdownMenuItem className="sidebar-account-figures" onClick={openBilling}>
                    <span className="sidebar-account-figure">
                      <span className="sidebar-account-figure-label">{t('billing.balance')}</span>
                      <span className="sidebar-account-figure-value" title={formatCredits(overview.account.balance, i18n.language)}>{creditFigure(overview.account.balance, i18n.language)}</span>
                    </span>
                    <span className="sidebar-account-figure">
                      <span className="sidebar-account-figure-label">{t('billing.quota')}</span>
                      <span className="sidebar-account-figure-value" title={formatCredits(overview.account.quota, i18n.language)}>{creditFigure(overview.account.quota, i18n.language)}</span>
                    </span>
                  </DropdownMenuItem>
                ) : billingNote ? <p className="sidebar-account-note">{billingNote}</p> : null}
                <DropdownMenuItem className={cn('sidebar-account-action', urgent && 'is-solid')} onClick={openBilling}>
                  {t('nav.viewCredits')}
                </DropdownMenuItem>
              </div>
            )}
            <DropdownMenuItem onClick={() => openSettings('account')}>
              <HugeiconsIcon icon={UserIcon} size={16} strokeWidth={1.6} />
              {t('nav.account')}
              <HugeiconsIcon icon={ArrowRight01Icon} size={14} strokeWidth={1.8} className="sidebar-account-chevron" />
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => openSettings()}>
              <HugeiconsIcon icon={Settings02Icon} size={16} strokeWidth={1.6} />
              {t('nav.settings')}
              <HugeiconsIcon icon={ArrowRight01Icon} size={14} strokeWidth={1.8} className="sidebar-account-chevron" />
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <HugeiconsIcon icon={PaintBoardIcon} size={16} strokeWidth={1.6} />
                {t('settings.appearance.theme')}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="sidebar-popup">
                <DropdownMenuRadioGroup value={theme}>
                  {ACCOUNT_THEMES.map((id) => (
                    <DropdownMenuRadioItem key={id} value={id} onClick={(event) => {
                      if (theme === id) return
                      revealTheme(themeRevealOrigin(event.currentTarget, event), () => updatePrefs({ theme: id }))
                    }}>
                      {t(`settings.appearance.${id}`)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            {/* 本机还有别的账号时给子菜单列出来；只有当前这一个就直接是“添加账号” */}
            {others.length > 0 ? (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <HugeiconsIcon icon={UserSwitchIcon} size={16} strokeWidth={1.6} />
                  {t('nav.switchAccount')}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="sidebar-popup">
                  {others.map((a) => {
                    const item = accountLabel(a)
                    return (
                      <DropdownMenuItem key={a.id} disabled={signIn.busy} onClick={() => setSwitching(a)}>
                        <AccountAvatar user={masked ? null : a.user} className="sidebar-user-avatar sidebar-user-avatar-sm" aria-hidden="true" />
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate">{displayName(item.name)}</span>
                          <span className="truncate text-xs text-muted-foreground">{a.loggedIn ? item.host : t('settings.account.signedOut')}</span>
                        </span>
                      </DropdownMenuItem>
                    )
                  })}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem disabled={signIn.busy} onClick={() => void navigate('/login?add=1')}>{t('nav.addAccount')}</DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : (
              <DropdownMenuItem disabled={signIn.busy} onClick={() => void navigate('/login?add=1')}>
                <HugeiconsIcon icon={UserSwitchIcon} size={16} strokeWidth={1.6} />
                {t('nav.addAccount')}
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => showFeedback()}>
              <HugeiconsIcon icon={Comment01Icon} size={16} strokeWidth={1.6} />
              {t('feedback.entry')}
            </DropdownMenuItem>
            <UpdateAction variant="menu" status={updateStatus} check={checkForUpdates} />
            <DropdownMenuItem title={WEBSITE_URL} onClick={openLink(websiteUrl('sidebar-menu'))}>
              <HugeiconsIcon icon={Globe02Icon} size={16} strokeWidth={1.6} />
              {t('nav.website')}
              <HugeiconsIcon icon={LinkSquare01Icon} size={12} strokeWidth={1.8} className="ml-auto text-muted-foreground" />
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {/* 退出不删数据、随时能再登录，不用红色；红色留给设置页里的“移除账号” */}
            <DropdownMenuItem onClick={() => setLogoutOpen(true)}>
              <HugeiconsIcon icon={Logout01Icon} size={16} strokeWidth={1.6} />
              {t('nav.logout')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {/* 行尾齿轮直达设置；更新操作统一在账号菜单里。 */}
        <span className="sidebar-user-tail">
          <button
            type="button"
            className={cn('sidebar-user-settings', settingsOpen && 'is-active')}
            aria-label={t('nav.settings')}
            title={t('nav.settings')}
            aria-haspopup="dialog"
            aria-expanded={settingsOpen}
            onClick={() => openSettings()}
          >
            <HugeiconsIcon icon={Settings02Icon} size={16} strokeWidth={1.6} />
          </button>
        </span>
        {/* 和设置页账号分区同一套确认文案：有凭证是“切换”，没凭证要开浏览器“重新登录” */}
        <AlertDialog open={switching !== null} onOpenChange={(open) => !open && setSwitching(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t(switching?.loggedIn === false ? 'settings.account.reLoginTitle' : 'settings.account.switchTitle', { name: switching ? displayName(switching.user.name) : '' })}</AlertDialogTitle>
              <AlertDialogDescription>{t(switching?.loggedIn === false ? 'settings.account.reLoginDesc' : 'settings.account.switchDesc')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
              <AlertDialogAction onClick={confirmSwitch}>{t(switching?.loggedIn === false ? 'settings.account.reLogin' : 'settings.account.switch')}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
