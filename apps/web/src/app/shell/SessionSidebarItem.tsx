/**
 * [INPUT]: 依赖会话投影、窗口语言、共享设计准入订阅、当前专家头像、提醒选择器、路由及父侧栏传入的选择和菜单动作。
 * [OUTPUT]: 提供会话行、可批量选择判定、随设计协商更新的只读提示、归档时间、运行圆点及按类型区分的悬停与读屏说明；父侧栏协调菜单状态，悬停不关闭菜单；窗口化列表保留完整位置和数量。
 * 标题使用 SidebarTitle，按实际距离加减速滚动，并将关系样式限定到标题节点。
 * 会话菜单向主内容展开。
 * [POS]: AppSidebar 的会话行；提醒与菜单共用行尾位置，归档无提醒时保留时间。
 * 完成提醒与后台命令并存时，行尾保留完成提醒，标题与可访问名称说明两者。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { NavLink, useLocation, useNavigate } from 'react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import { MoreHorizontalIcon } from '@hugeicons/core-free-icons'
import { SidebarMenuAction, SidebarMenuButton, SidebarMenuItem } from '@monkeyai/ui/components/sidebar'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { useSessions, type SessionSummary } from '@/features/sessions/store'
import { isDesignExecutor } from '@/features/sessions/session-status'
import { isArchived, sessionLabel } from '@/features/sessions/session-groups'
import { useDesignAvailable } from '@/services/design/availability'
import { archivedListTimeLabel } from './archived-time'
import { SessionExpertIcon } from './SessionExpertIcon'
import { SidebarTitle } from './SidebarTitle'
import { backgroundFlagsOf, badgeOf, isRunningBadge, SidebarReminder } from './SidebarReminder'

/** 执行中的会话不能删除，也不能被批量选中。 */
export const isSessionSelectable = (session: SessionSummary) => session.status !== 'running'

export function SessionSidebarItem({ session: s, listPosition, listSize, pathname, selected, selecting, menuOpen, actionOpen, onActionOpenChange, menu, onSelect }: {
  session: SessionSummary
  listPosition?: number
  listSize?: number
  pathname: string
  selected: boolean
  /** 已经有选中项：普通点击也切换选中，不再打开会话 */
  selecting: boolean
  /** 侧栏共用的右键菜单正开在这一行上 */
  menuOpen: boolean
  /** 这一行的 ⋯ 菜单正开着 */
  actionOpen: boolean
  onActionOpenChange(open: boolean): void
  /** ⋯ 里的条目，和右键菜单是同一份 */
  menu: ReactNode
  onSelect(range: boolean): void
}) {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const status = useSessions(state => badgeOf(s, state))
  const completedWithCommands = useSessions(state => status === 'success' && backgroundFlagsOf(s, state.views[s.id]).processesRunning)
  const designExecutor = useSessions(state => {
    const view = state.views[s.id]
    return isDesignExecutor(view && (view.configurationRevision ?? 0) >= (s.configurationRevision ?? 0) ? view : s)
  })
  const designAvailable = useDesignAvailable()
  const remoteReadOnly = !designAvailable && designExecutor
  // ⋯ 和右键是两套菜单。任何一套开着，行都保持打开时的样子。
  const rowMenuOpen = menuOpen || actionOpen
  const to = `/sessions/${s.id}`
  const archived = isArchived(s)
  const label = sessionLabel(s, t('nav.newSession'))
  const statusLabel = completedWithCommands ? t('status.completedWithCommands') : status ? t(`status.${status}`) : undefined
  const archivedTime = archived ? archivedListTimeLabel(s.archivedAt || s.updatedAt, t, i18n.language) : null
  return (
    <SidebarMenuItem
      className="sidebar-session"
      aria-posinset={listPosition}
      aria-setsize={listSize}
      data-context-session={s.id}
      data-menu-open={rowMenuOpen || undefined}
    >
      <SidebarMenuButton title={completedWithCommands || isRunningBadge(status) ? statusLabel : undefined} aria-label={[label, statusLabel, remoteReadOnly && t('design.remoteReadOnly')].filter(Boolean).join(' · ')} isActive={pathname === to} className={remoteReadOnly ? 'opacity-50' : undefined} data-remote-readonly={remoteReadOnly || undefined} data-selected={selected || undefined} data-archived={archived || undefined} render={<NavLink to={to}
        // Shift 点击时不让浏览器选中文字。
        onMouseDown={event => { if (event.shiftKey) event.preventDefault() }}
        onClick={event => {
          if (event.defaultPrevented || event.button !== 0 || event.altKey) return
          event.preventDefault()
          // ⌘/Ctrl 点击切换选中，Shift 点击选一段；已经有选中项时普通点击也切换。都不打开会话。
          // 执行中的会话选不了，照常打开。没有选中项时普通点击立即切换页面，不被 token 更新抢占。
          if (event.metaKey || event.ctrlKey || event.shiftKey || (selecting && isSessionSelectable(s))) {
            onSelect(event.shiftKey)
            return
          }
          void navigate(to, { flushSync: true, replace: location.pathname === to && !location.search && !location.hash, state: { reopenTaskTab: s.id } })
        }} />}>
        <span className="inline-flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
          <SessionExpertIcon session={s} />
        </span>
        <SidebarTitle>{label}</SidebarTitle>
        {remoteReadOnly && <span className="shrink-0 text-xs">{t('design.remoteReadOnly')}</span>}
        {status ? <SidebarReminder status={status} /> : archivedTime && <span className="sidebar-archived-time">{archivedTime}</span>}
      </SidebarMenuButton>
      {/* 提醒按文字实际宽度占位；悬停只改变可见性，标题不跳动。 */}
      <DropdownMenu open={actionOpen} onOpenChange={onActionOpenChange}>
        <DropdownMenuTrigger render={<SidebarMenuAction showOnHover aria-label={`${label} · ${t('composer.actions')}`} />}>
          <HugeiconsIcon icon={MoreHorizontalIcon} size={16} />
        </DropdownMenuTrigger>
        <DropdownMenuContent side={i18n.dir() === 'rtl' ? 'left' : 'right'} align="start" className="sidebar-popup">
          {menu}
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  )
}
