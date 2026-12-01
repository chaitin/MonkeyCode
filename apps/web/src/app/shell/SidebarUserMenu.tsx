/**
 * [INPUT]: 依赖当前账号与本机账号列表、按所属服务器回退的账号头像、共享 Badge、登录流程及退出弹窗开关、设备子菜单、设置 / 主题 / 反馈 / 更新入口、外观偏好、宿主外链、官网地址。
 * [OUTPUT]: 提供侧栏账号行与加宽的账户卡片；不展示或读取积分概览；账号与设置直接打开弹窗，不显示子菜单箭头；设备子菜单列出可切换设备并勾选当前设备；主题悬停列出浅色、深色、冰川蓝、磨砂灰和跟随系统，点选后按设置页同一套圆形揭开写入偏好；切换先确认，退出交给 LogoutDialog；定制版不显示官网外链。
 * [POS]: 侧栏底部的账号入口。列表标识当前账号与重新登录状态，切换确认显示目标服务器，名称与邮箱继承侧栏打码状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { AccountSummary } from '@monkeyai/host-bridge'
import { HugeiconsIcon } from '@hugeicons/react'
import { Comment01Icon, Globe02Icon, LinkSquare01Icon, Logout01Icon, PaintBoardIcon, Settings02Icon, UserIcon, UserSwitchIcon } from '@hugeicons/core-free-icons'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@monkeyai/ui/components/alert-dialog'
import { Badge } from '@monkeyai/ui/components/badge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@monkeyai/ui/components/sidebar'
import { cn } from '@monkeyai/ui/lib/utils'
import { AccountAvatar } from '@/entities/account/AccountAvatar'
import { oemBrand } from '@/entities/branding/oem'
import { maskEmail, maskName, useIdentityMasked } from '@/entities/account/identity'
import { accountLabel, useAuth } from '@/entities/account/store'
import { useSignIn } from '@/features/auth/useSignIn'
import { AccountConfirmationIdentity } from '@/features/auth/AccountPicker'
import { useLogoutDialog } from '@/features/auth/logout-dialog'
import { useFeedbackDialog } from '@/features/feedback/dialog-store'
import { PhonePairingButton } from '@/features/pairing/PhonePairingButton'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { UpdateAction } from '@/features/updates/UpdateAction'
import { UpdateBadge } from '@/features/updates/UpdateBadge'
import { updateIndicator } from '@/features/updates/indicator'
import { useUpdateStatus } from '@/features/updates/useUpdateStatus'
import { host } from '@/services/host'
import { WEBSITE_URL, websiteUrl } from '@/shared/links'
import { forcedTheme, usePrefs, type Theme } from '@/shared/prefs/store'
import { revealTheme, themeRevealOrigin } from '@/shared/theme/theme-transition'
import { notifyError } from '@/shared/notify-error'
import { DeviceSwitcher } from './DeviceSwitcher'
import { IconButtonTip } from '@/shared/ui/IconButtonTip'

const ACCOUNT_THEMES: Theme[] = ['light', 'dark', 'century-blue', 'textured-gray', 'system']

// 更新统一收在账号菜单，头像红点提示新版本；右端齿轮直达设置。
export function SidebarUserMenu({ compact = false }: { compact?: boolean } = {}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const account = useAuth((s) => s.account)
  const accounts = useAuth((s) => s.accounts)
  const signIn = useSignIn()
  const { isOpen: settingsOpen, show: openSettings } = useSettingsDialog()
  const showFeedback = useFeedbackDialog((s) => s.show)
  const { status: updateStatus, check: checkForUpdates } = useUpdateStatus()
  const update = updateIndicator(updateStatus)
  const [menuOpen, setMenuOpen] = useState(false)
  // 与设置页共用切换确认文案。
  const [switching, setSwitching] = useState<AccountSummary | null>(null)
  const [switchOpen, setSwitchOpen] = useState(false)
  const setLogoutOpen = useLogoutDialog(s => s.setOpen)
  const theme = usePrefs((s) => s.theme)
  const updatePrefs = usePrefs((s) => s.update)
  // 定制版不展示厂商官网入口；反馈和更新仍按构建结果提供。
  const showWebsite = oemBrand().id === 'default'

  // 打码：偏好里勾了「隐藏名字和邮箱」，或者反馈正在截图；名字留首字、邮箱留首字和域名、头像换成默认头像，切换账号的列表和确认框同样处理
  const masked = useIdentityMasked()
  const displayName = (value: string) => (masked ? maskName(value) : value)
  const name = account ? displayName(account.user.name) : t('settings.account.notLoggedIn')
  const accountMenuLabel = [name, t('nav.accountMenu'), update && t('settings.updates.available', { version: update.version })].filter(Boolean).join(' · ')
  const label = account ? accountLabel(account) : null
  // 第二行是账号标识：邮箱，没有邮箱就给服务器域名。团队名顶部品牌区已经有了，这里不重复
  const email = account?.user.email ?? ''
  const detail = email ? (masked ? maskEmail(email) : email) : label?.host || ''
  const others = accounts.filter((a) => a.id !== account?.id)

  const openLink = (url: string) => () => void host.openExternal(url).catch((err: unknown) => notifyError(err))
  const confirmSwitch = () => {
    const target = switching
    if (!switchOpen || !target) return
    setSwitchOpen(false)
    void signIn.switchTo(target.id).then((result) => {
      // 换了账号就把路由带回工作台：原来的会话属于上一个账号，留在 /sessions/:id 会是一个不存在的会话
      if (result === 'switched') void navigate('/', { replace: true })
    })
  }
  // 登录流程的错误文案在 hook 里，这里没有设置页那块常驻的错误区域，用通知顶上
  useEffect(() => { if (signIn.error) toast.error(signIn.error) }, [signIn.error])

  const shortcuts = (
    <span className="sidebar-user-tail">
      <PhonePairingButton compact={compact} />
      <IconButtonTip label={t('nav.settings')} side={compact ? 'right' : 'top'}>
        <button type="button" className={cn('sidebar-user-settings', settingsOpen && 'is-active')} aria-label={t('nav.settings')}
          aria-haspopup="dialog" aria-expanded={settingsOpen} onClick={() => openSettings()}>
          <HugeiconsIcon icon={Settings02Icon} size={16} strokeWidth={1.6} />
        </button>
      </IconButtonTip>
    </span>
  )
  return (
    <SidebarMenu>
      <SidebarMenuItem className="sidebar-user" data-menu-open={menuOpen || undefined}>
        {compact && shortcuts}
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger render={<SidebarMenuButton size="lg" className="sidebar-user-button" aria-label={accountMenuLabel}
            tooltip={compact ? { children: name || t('nav.accountMenu'), hidden: menuOpen, sideOffset: 8 } : undefined} title={!compact && detail || undefined} />}>
            <span className="relative shrink-0">
              <AccountAvatar user={masked ? null : account?.user} server={account?.server ?? null} className="sidebar-user-avatar" aria-hidden="true" />
              <UpdateBadge status={updateStatus} className="absolute top-0 right-0 ring-2 ring-sidebar" />
            </span>
            <span className="sidebar-user-text">
              <span className="sidebar-user-name">{name}</span>
              {detail && <span className="sidebar-user-sub">{detail}</span>}
            </span>
          </DropdownMenuTrigger>
          {/* 卡片比这一行宽，正下方已经是名字和邮箱，所以不再带一遍头部。 */}
          <DropdownMenuContent side="top" align="start" sideOffset={8} className="sidebar-popup sidebar-account-card">
            <DropdownMenuItem onClick={() => openSettings('account')}>
              <HugeiconsIcon icon={UserIcon} size={16} strokeWidth={1.6} />
              {t('nav.account')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => openSettings()}>
              <HugeiconsIcon icon={Settings02Icon} size={16} strokeWidth={1.6} />
              {t('nav.settings')}
            </DropdownMenuItem>
            <DeviceSwitcher key={account?.id} />
            {!forcedTheme && <DropdownMenuSub>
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
            </DropdownMenuSub>}
            {/* 本机还有别的账号时给子菜单列出来；只有当前这一个就直接是“添加账号” */}
            {others.length > 0 ? (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <HugeiconsIcon icon={UserSwitchIcon} size={16} strokeWidth={1.6} />
                  {t('nav.switchAccount')}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="sidebar-popup">
                  {accounts.map((a) => {
                    const item = accountLabel(a)
                    const current = a.id === account?.id
                    return (
                      <DropdownMenuItem key={a.id} aria-current={current ? 'true' : undefined} disabled={signIn.busy} closeOnClick={!current} onClick={() => {
                        if (current) return
                        setSwitching(a)
                        setSwitchOpen(true)
                      }}>
                        <AccountAvatar user={masked ? null : a.user} server={a.server} className="sidebar-user-avatar sidebar-user-avatar-sm" aria-hidden="true" />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="flex items-center gap-2">
                            <bdi className="truncate">{displayName(item.name)}</bdi>
                            {current && <Badge variant="secondary">{t('settings.account.current')}</Badge>}
                            {!a.loggedIn && <Badge variant="outline">{t('settings.account.signedOut')}</Badge>}
                          </span>
                          <bdi dir="ltr" className="truncate text-xs text-muted-foreground" title={a.server.url}>{item.host}</bdi>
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
            {showWebsite && (
              <DropdownMenuItem title={WEBSITE_URL} onClick={openLink(websiteUrl('sidebar-menu'))}>
                <HugeiconsIcon icon={Globe02Icon} size={16} strokeWidth={1.6} />
                {t('nav.website')}
                <HugeiconsIcon icon={LinkSquare01Icon} size={12} strokeWidth={1.8} className="ml-auto text-muted-foreground" />
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            {/* 退出不删数据、随时能再登录，不用红色；红色留给设置页里的“移除账号” */}
            <DropdownMenuItem onClick={() => setLogoutOpen(true)}>
              <HugeiconsIcon icon={Logout01Icon} size={16} strokeWidth={1.6} />
              {t('nav.logout')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {!compact && shortcuts}
        {/* 和设置页账号分区同一套确认文案：有凭证是“切换”，没凭证要开浏览器“重新登录” */}
        <AlertDialog open={switchOpen} onOpenChange={setSwitchOpen} onOpenChangeComplete={open => { if (!open) setSwitching(null) }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t(switching?.loggedIn === false ? 'settings.account.reLoginTitle' : 'settings.account.switchTitle', { name: switching ? displayName(switching.user.name) : '' })}</AlertDialogTitle>
              <AlertDialogDescription render={<div />} className="space-y-2">
                {switching && <AccountConfirmationIdentity account={switching} masked={masked} />}
                <p>{t(switching?.loggedIn === false ? 'settings.account.reLoginDesc' : 'settings.account.switchDesc')}</p>
              </AlertDialogDescription>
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
