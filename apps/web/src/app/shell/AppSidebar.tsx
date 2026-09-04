import { useTranslation } from 'react-i18next'
import { NavLink, useLocation, useNavigate } from 'react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import { CheckmarkCircle02Icon, Logout01Icon, PlusSignIcon, Settings02Icon, UserAdd01Icon, UserIcon } from '@hugeicons/core-free-icons'
import logo from '@monkeyai/ui/assets/logo.png'
import { Avatar, AvatarFallback } from '@monkeyai/ui/components/avatar'
import { Button } from '@monkeyai/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@monkeyai/ui/components/dropdown-menu'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarTrigger,
} from '@monkeyai/ui/components/sidebar'
import { cn } from '@monkeyai/ui/lib/utils'
import { accountLabel, useAuth } from '@/features/auth/store'
import { Shortcut } from '@/shared/hotkeys/Shortcut'
import { useSessions, type SessionStatus } from '@/features/sessions/store'

const STATUS_DOT: Record<SessionStatus, string> = {
  created: 'bg-muted-foreground/40',
  running: 'bg-emerald-500 animate-pulse',
  idle: 'bg-muted-foreground/40',
  interrupted: 'bg-amber-500',
  error: 'bg-destructive',
}

export function AppSidebar() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const account = useAuth((s) => s.account)
  const accounts = useAuth((s) => s.accounts)
  const logout = useAuth((s) => s.logout)
  const switchAccount = useAuth((s) => s.switchAccount)
  const sessions = useSessions((s) => s.sessions)
  const running = sessions.filter((s) => s.status === 'running')
  const recent = sessions.filter((s) => s.status !== 'running')

  return (
    <Sidebar collapsible="offcanvas">
      <SidebarHeader className="h-12 flex-row items-center gap-2 px-3">
        <img src={logo} alt="" className="size-5 rounded-[5px]" draggable={false} />
        <span className="text-sm font-semibold">{t('app.name')}</span>
        <SidebarTrigger className="ml-auto" />
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <Button className="w-full justify-start" variant="outline" onClick={() => navigate('/')}>
              <HugeiconsIcon icon={PlusSignIcon} size={16} />
              {t('nav.newSession')}
              <Shortcut combo="mod+n" className="ml-auto" />
            </Button>
          </SidebarGroupContent>
        </SidebarGroup>

        {[
          { label: t('nav.running'), items: running },
          { label: t('nav.recent'), items: recent },
        ]
          .filter((group) => group.items.length > 0)
          .map((group) => (
          <SidebarGroup key={group.label}>
            <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.items.map((s) => {
                  const to = `/sessions/${s.id}`
                  return (
                    <SidebarMenuItem key={s.id}>
                      <SidebarMenuButton isActive={pathname === to} render={<NavLink to={to} />}>
                        <span className={cn('size-2 shrink-0 rounded-full', STATUS_DOT[s.status])} />
                        <span className="truncate">{s.title || s.cwd.split('/').pop() || s.id}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  )
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={pathname.startsWith('/settings')} render={<NavLink to="/settings" />}>
              <HugeiconsIcon icon={Settings02Icon} size={16} />
              <span>{t('nav.settings')}</span>
              <Shortcut combo="mod+," className="ml-auto" />
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger render={<SidebarMenuButton />}>
                <Avatar className="size-6">
                  <AvatarFallback>
                    <HugeiconsIcon icon={UserIcon} size={14} />
                  </AvatarFallback>
                </Avatar>
                <span className="truncate">{account?.user.name ?? t('nav.account')}</span>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="w-64">
                <DropdownMenuGroup>
                  <DropdownMenuLabel>{t('nav.accounts')}</DropdownMenuLabel>
                  {accounts.map((a) => {
                    const label = accountLabel(a)
                    const isCurrent = a.id === account?.id
                    return (
                      <DropdownMenuItem
                        key={a.id}
                        disabled={isCurrent}
                        onClick={() => {
                          void switchAccount(a.id).then(() => navigate('/', { replace: true }))
                        }}
                      >
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate">{label.name}</span>
                          <span className="truncate text-xs text-muted-foreground">{label.host}</span>
                        </span>
                        {isCurrent && <HugeiconsIcon icon={CheckmarkCircle02Icon} size={16} className="text-primary" />}
                      </DropdownMenuItem>
                    )
                  })}
                  <DropdownMenuItem onClick={() => navigate('/login?add=1')}>
                    <HugeiconsIcon icon={UserAdd01Icon} size={16} />
                    {t('nav.addAccount')}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => navigate('/settings/account')}>
                  <HugeiconsIcon icon={UserIcon} size={16} />
                  {t('settings.sections.account')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => {
                    void logout().then(() => navigate('/login', { replace: true }))
                  }}
                >
                  <HugeiconsIcon icon={Logout01Icon} size={16} />
                  {t('nav.logout')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
