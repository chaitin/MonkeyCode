/** 灰色标题栏横排未归档主任务；超出数量上限时可点击下拉按钮选择任务。 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { NavLink, useNavigate } from 'react-router'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { HugeiconsIcon } from '@hugeicons/react'
import { Folder02Icon } from '@hugeicons/core-free-icons'
import { isArchived, sessionLabel, type SessionGroups } from '@/features/sessions/session-groups'
import { host } from '@/services/host'
import { useNewSession } from './useNewSession'
import { useSessions, type SessionSummary } from '@/features/sessions/store'
import { sessionDisplayStatus, hasPendingStyleChoice } from '@/features/sessions/session-status'
import { hasRunningAgents } from '@/features/sessions/attention'
import { SessionTabDot } from '@/features/sessions/SessionStatus'
import { SidebarSessionList } from './SidebarSessionList'
import { SessionExpertIcon } from './SessionExpertIcon'
import { badgeOf, SidebarReminder } from './SidebarReminder'

type PickerGroups = {
  groups: Pick<SessionGroups, 'pinned' | 'time'> & { scheduled: SessionSummary[] }
  projectRows: { project: { id: string; name: string }; tasks: SessionSummary[] }[]
}

const VISIBLE_TAB_TARGET = 8

export function CompactSessionPicker(props: PickerGroups & {
  current?: SessionSummary; sessions: SessionSummary[]; closedTabs: ReadonlySet<string>; onCloseTab(id: string): void
}) {
  return <TaskStrip {...props} />
}

function TaskStrip({ current, sessions, groups, projectRows, closedTabs, onCloseTab }: PickerGroups & {
  current?: SessionSummary; sessions: SessionSummary[]; closedTabs: ReadonlySet<string>; onCloseTab(id: string): void
}) {
  const { t } = useTranslation()
  const newSession = useNewSession()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const hoverTimer = useRef<number | undefined>(undefined)
  const clearHover = () => window.clearTimeout(hoverTimer.current)
  const hoverOpen = () => { clearHover(); hoverTimer.current = window.setTimeout(() => setOpen(true), 80) }
  const hoverClose = () => { clearHover(); hoverTimer.current = window.setTimeout(() => setOpen(false), 180) }
  useEffect(() => clearHover, [])
  const strip = useRef<HTMLDivElement>(null)
  const tabs = useMemo(() => sessions.filter(s => !s.parent && !isArchived(s) && !closedTabs.has(s.id))
    .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id)), [sessions, closedTabs])
  const closeTab = (index: number, keyboard: boolean) => {
    const closing = tabs[index]
    const next = tabs[index + 1] ?? tabs[index - 1]
    setOpen(false)
    onCloseTab(closing.id)
    if (closing.id === current?.id) void navigate(next ? '/sessions/' + next.id : '/', { replace: true })
    if (keyboard) requestAnimationFrame(() => {
      const target = next ? strip.current?.querySelector<HTMLElement>('[data-task-id="' + CSS.escape(next.id) + '"]') : strip.current?.parentElement?.querySelector<HTMLElement>('.window-task-add')
      target?.focus()
    })
  }
  useLayoutEffect(() => {
    strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current?.id, tabs.length])
  useEffect(() => {
    const el = strip.current
    if (!el) return
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY || el.scrollWidth <= el.clientWidth) return
      const before = el.scrollLeft
      el.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientWidth : 1)
      if (before !== el.scrollLeft) event.preventDefault()
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])
  return <Popover open={open && tabs.length > VISIBLE_TAB_TARGET} onOpenChange={setOpen}><nav className="window-task-strip" hidden={!tabs.length} data-host-platform={host.platform} aria-label={t('nav.switchTask')}
    data-many={tabs.length > VISIBLE_TAB_TARGET || undefined} style={{ '--task-slots': Math.max(1, Math.min(tabs.length, VISIBLE_TAB_TARGET)) } as CSSProperties}>
    <div className="window-task-scroll" ref={strip}>
      {tabs.map((session, index) => <TaskTab key={session.id} session={session} active={session.id === current?.id} select={() => {
        setOpen(false)
        if (session.id !== current?.id) void navigate('/sessions/' + session.id)
      }} close={keyboard => closeTab(index, keyboard)} />)}
    </div>
    <button type="button" className="window-task-add" onClick={newSession} title={t('projects.newTask')} aria-label={t('projects.newTask')}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M8 2.5v11M2.5 8h11" /></svg>
    </button>
    {tabs.length > VISIBLE_TAB_TARGET && <PopoverTrigger className="window-task-add" data-task-overflow="" aria-label={t('nav.switchTask')} title={t('nav.switchTask')} onPointerEnter={hoverOpen} onPointerLeave={hoverClose}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3.5 6 4.5 4.5L12.5 6" /></svg>
    </PopoverTrigger>}
  </nav>
    <PopoverContent side="bottom" align="end" sideOffset={6} className="compact-session-picker" initialFocus={input => input === 'keyboard'} onPointerEnter={clearHover} onPointerLeave={hoverClose}>
      <PopoverTitle className="sr-only">{t('nav.switchTask')}</PopoverTitle>
      <PickerList groups={groups} projectRows={projectRows} close={() => setOpen(false)} />
    </PopoverContent>
  </Popover>
}

function TaskTab({ session, active, select, close }: { session: SessionSummary; active: boolean; select(): void; close(keyboard: boolean): void }) {
  const { t } = useTranslation()
  const id = session.id
  const viewTitle = useSessions(state => state.views[id]?.title)
  const name = viewTitle || sessionLabel(session, t('nav.newSession'))
  const status = useSessions(state => {
    const view = state.views[id]
    const execution = view?.status ?? session.status
    const display = sessionDisplayStatus(execution, !!view?.ask, !!view?.question || hasPendingStyleChoice(view?.toolCalls), state.attention[id])
    if ((!display || display === 'success') && (session.agentsRunning ?? hasRunningAgents(view))) return 'running'
    return display ?? execution
  })
  const statusLabel = t('status.' + status)
  const closeLabel = t('nav.closeTaskTab', { name })
  return <div className="window-task-item"><button type="button" className="window-task-tab" data-task-id={id} aria-current={active ? 'page' : undefined} onClick={select}
    aria-label={[name, statusLabel, t('nav.switchTask')].join(' · ')}>
    <SessionExpertIcon session={session} />
    <span className="window-task-name">{name}</span>
  </button>
    <button type="button" className="window-task-close" title={closeLabel} aria-label={closeLabel}
      onClick={event => close(event.detail === 0)}>
      <SessionTabDot status={status} />
      <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" /></svg>
    </button></div>
}

function PickerList({ groups, projectRows, close }: PickerGroups & { close(): void }) {
  const { t } = useTranslation()
  const projects = projectRows.filter(row => row.tasks.length)
  const list = (items: SessionSummary[]) => <SidebarSessionList sessions={items} renderSession={(s, index, total) =>
      <li key={s.id} data-context-session={s.id} aria-posinset={index} aria-setsize={total}>
        <PickerRow session={s} close={close} />
      </li>} />
  return <div className="sidebar-content compact-session-scroll">
    {groups.pinned.length > 0 && <section><h3>{t('nav.pinned')}</h3>{list(groups.pinned)}</section>}
    {groups.scheduled.length > 0 && <section><h3>{t('schedule.title')}</h3>{list(groups.scheduled)}</section>}
    {projects.length > 0 && <section><h3>{t('projects.title')}</h3>
      {projects.map(({ project, tasks }) => <section key={project.id} className="compact-session-project" aria-label={project.name}>
        <h4><HugeiconsIcon icon={Folder02Icon} size={15} strokeWidth={1.5} /><span className="truncate" title={project.name}>{project.name}</span></h4>
        {list(tasks)}
      </section>)}
    </section>}
    {groups.time.map(group => <section key={group.key}><h3>{t('nav.' + group.key)}</h3>{list(group.items)}</section>)}
    {!groups.pinned.length && !groups.scheduled.length && !projects.length && !groups.time.length && <p className="px-2 py-3 text-xs text-muted-foreground">{t('nav.noUnarchived')}</p>}
  </div>
}

function PickerRow({ session, close }: { session: SessionSummary; close(): void }) {
  const { t } = useTranslation()
  const label = sessionLabel(session, t('nav.newSession'))
  const status = useSessions(state => badgeOf(session, state))
  return <NavLink to={'/sessions/' + session.id} state={{ reopenTaskTab: session.id }} className="compact-session-row" onClick={close} title={label}
    aria-label={[label, status && t('status.' + status)].filter(Boolean).join(' · ')}>
    <SessionExpertIcon session={session} />
    <span className="min-w-0 flex-1 truncate">{label}</span>
    {status && <span className="compact-session-state"><SidebarReminder status={status} />{status === 'running' && t('status.running')}</span>}
  </NavLink>
}
