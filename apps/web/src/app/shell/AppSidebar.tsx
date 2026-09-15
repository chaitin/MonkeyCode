import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { NavLink, useLocation, useNavigate } from 'react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  Delete02Icon,
  Edit02Icon,
  FolderAddIcon,
  FolderOpenIcon,
  MoreHorizontalIcon,
  NoteEditIcon,
  Search01Icon,
  Settings02Icon,
} from '@hugeicons/core-free-icons'
import logo from '@monkeyai/ui/assets/logo.png'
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
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Input } from '@monkeyai/ui/components/input'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarTrigger,
} from '@monkeyai/ui/components/sidebar'
import { cn } from '@monkeyai/ui/lib/utils'
import { useSessions, type SessionSummary } from '@/features/sessions/store'
import { sessionDisplayStatus } from '@/features/sessions/session-status'
import { SessionStatusBadge } from '@/features/sessions/SessionStatus'
import { useProjects } from '@/features/projects/store'
import { CreateProjectDialog } from '@/features/projects/CreateProjectDialog'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { host } from '@/services/host'
import { Shortcut } from '@/shared/hotkeys/Shortcut'
import { notifyError } from '@/shared/notify-error'
import './sidebar.css'

type GroupKey = 'today' | 'yesterday' | 'week' | 'older'

/** 会话统一按最近活动时间分组。 */
function groupSessions(sessions: SessionSummary[]): { key: GroupKey; items: SessionSummary[] }[] {
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const day = 24 * 60 * 60 * 1000
  const buckets: Record<GroupKey, SessionSummary[]> = { today: [], yesterday: [], week: [], older: [] }
  for (const s of sessions) {
    const t = Date.parse(s.updatedAt) || 0
    if (t >= startOfToday) buckets.today.push(s)
    else if (t >= startOfToday - day) buckets.yesterday.push(s)
    else if (t >= startOfToday - 7 * day) buckets.week.push(s)
    else buckets.older.push(s)
  }
  return (Object.keys(buckets) as GroupKey[]).map((key) => ({ key, items: buckets[key] })).filter((g) => g.items.length > 0)
}

export const sessionLabel = (s: { title: string; cwd: string; id: string; isDefaultWorkspace?: boolean }, fallback = '') =>
  s.title || (s.isDefaultWorkspace ? fallback : s.cwd.split('/').pop() || s.id)

export function AppSidebar() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { isOpen: settingsOpen, show: openSettings } = useSettingsDialog()
  const sessions = useSessions((s) => s.sessions)
  const ready = useSessions((s) => s.ready)
  const projects = useProjects((s) => s.projects)
  const projectsLoaded = useProjects((s) => s.loaded)
  const projectsError = useProjects((s) => s.error)
  const loadProjects = useProjects((s) => s.load)
  const setExpanded = useProjects((s) => s.setExpanded)
  const [creatingProject, setCreatingProject] = useState(false)
  useEffect(() => {
    if (ready && !projectsLoaded && !projectsError) void loadProjects()
  }, [ready, projectsLoaded, projectsError, loadProjects])
  const rename = useSessions((s) => s.rename)
  const remove = useSessions((s) => s.remove)
  const [query, setQuery] = useState('')
  const [renaming, setRenaming] = useState<SessionSummary | null>(null)
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? sessions.filter((s) => sessionLabel(s, t('nav.newSession')).toLowerCase().includes(q) || s.cwd.toLowerCase().includes(q)) : sessions
  }, [sessions, query, t])
  const groups = useMemo(() => groupSessions(filtered.filter((session) => !projects.some((project) => project.id === session.projectId))), [filtered, projects])
  const visibleProjects = projects.filter(
    (project) =>
      !query.trim() || (project.name + ' ' + project.cwd).toLowerCase().includes(query.trim().toLowerCase()) || filtered.some((session) => session.projectId === project.id),
  )
  const renderSession = (session: SessionSummary) => (
    <SessionSidebarItem key={session.id} session={session} pathname={pathname} onRename={() => setRenaming(session)} onDelete={() => setDeleting(session)} />
  )

  const groupLabel: Record<GroupKey, string> = {
    today: t('nav.today'),
    yesterday: t('nav.yesterday'),
    week: t('nav.week'),
    older: t('nav.older'),
  }

  return (
    <Sidebar collapsible="offcanvas" className="app-sidebar">
      <SidebarHeader className="sidebar-brand h-12 flex-row items-center gap-2 px-3">
        <img src={logo} alt="" className="size-5 rounded-[5px]" draggable={false} />
        <span className="text-sm font-semibold">{t('app.name')}</span>
        <SidebarTrigger className="ml-auto" />
      </SidebarHeader>

      <SidebarContent className="sidebar-content">
        <SidebarGroup className="sidebar-section sidebar-navigation gap-1">
          <SidebarGroupContent>
            <Button className="sidebar-compose w-full justify-start" variant="outline" size="sm" onClick={() => navigate('/', { flushSync: true })}>
              <HugeiconsIcon icon={NoteEditIcon} size={16} strokeWidth={1.6} />
              {t('nav.newSession')}
              <Shortcut combo="mod+n" className="ml-auto" />
            </Button>
          </SidebarGroupContent>
          {sessions.length > 0 && (
            <SidebarGroupContent className="sidebar-search relative">
              <HugeiconsIcon icon={Search01Icon} size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
              <SidebarInput placeholder={t('nav.search')} value={query} onChange={(e) => setQuery(e.target.value)} className="sidebar-search-input pl-8" />
            </SidebarGroupContent>
          )}
        </SidebarGroup>

        <SidebarGroup className="sidebar-section">
          <SidebarGroupLabel className="flex items-center justify-between">
            {t('projects.title')}
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label={t('projects.options')} title={t('projects.options')} />}>
                <HugeiconsIcon icon={MoreHorizontalIcon} size={15} strokeWidth={1.6} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="sidebar-popup">
                <DropdownMenuItem disabled={!ready} onClick={() => setCreatingProject(true)}>
                  <HugeiconsIcon icon={FolderAddIcon} size={15} strokeWidth={1.6} />
                  {t('projects.create')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarGroupLabel>
          <SidebarGroupContent>
            {projectsError && (
              <p role="alert" className="px-2 py-1 text-xs text-destructive">
                {projectsError}
                <Button type="button" variant="link" size="xs" className="ml-2" onClick={() => void loadProjects()}>
                  {t('session.retry')}
                </Button>
              </p>
            )}
            {projectsLoaded && projects.length === 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-auto w-full justify-start whitespace-normal text-left text-muted-foreground"
                onClick={() => setCreatingProject(true)}
              >
                {t('projects.empty')}
              </Button>
            )}
            <SidebarMenu>
              {visibleProjects.map((project) => {
                const active = pathname === `/projects/${project.id}` || sessions.some((session) => session.projectId === project.id && pathname === `/sessions/${session.id}`)
                // 记录过的展开状态按账号保存在项目里；没记录过的项目只在包含当前页面时展开
                const expanded = project.expanded ?? active
                const nameMatches = (project.name + ' ' + project.cwd).toLowerCase().includes(query.trim().toLowerCase())
                const tasks = (nameMatches ? sessions : filtered).filter((session) => session.projectId === project.id)
                return (
                  <SidebarMenuItem key={project.id}>
                    <SidebarMenuButton
                      title={project.cwd}
                      aria-expanded={expanded || !!query.trim()}
                      onClick={() => void setExpanded(project.id, !expanded).catch((err: unknown) => notifyError(err))}
                      className={cn('sidebar-project-toggle', active && 'font-medium')}
                    >
                      <HugeiconsIcon icon={expanded || query.trim() ? ArrowDown01Icon : ArrowRight01Icon} size={12} strokeWidth={1.6} />
                      <HugeiconsIcon icon={FolderOpenIcon} size={15} strokeWidth={1.5} />
                      <span className="truncate">{project.name}</span>
                    </SidebarMenuButton>
                    <SidebarMenuAction
                      showOnHover
                      className="sidebar-project-action"
                      aria-label={t('projects.newTaskIn', { name: project.name })}
                      title={t('projects.newTask')}
                      onClick={() => navigate(`/projects/${project.id}`, { flushSync: true })}
                    >
                      <HugeiconsIcon icon={NoteEditIcon} size={14} strokeWidth={1.6} />
                    </SidebarMenuAction>
                    {(expanded || query.trim()) && tasks.length > 0 && (
                      <SidebarMenu className="sidebar-project-tasks w-auto border-l border-sidebar-border">{tasks.map(renderSession)}</SidebarMenu>
                    )}
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {sessions.length === 0 && projects.length === 0 && <p className="px-4 py-2 text-xs text-muted-foreground">{t('nav.noSessions')}</p>}
        {query.trim() && groups.length === 0 && visibleProjects.length === 0 && <p className="px-4 py-2 text-xs text-muted-foreground">{t('nav.noMatch')}</p>}

        {groups.map((group) => (
          <SidebarGroup key={group.key} className="sidebar-section">
            <SidebarGroupLabel>{groupLabel[group.key]}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>{group.items.map(renderSession)}</SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={settingsOpen} aria-haspopup="dialog" aria-expanded={settingsOpen} onClick={() => openSettings()}>
              <HugeiconsIcon icon={Settings02Icon} size={16} />
              <span>{t('nav.settings')}</span>
              <Shortcut combo="mod+," className="ml-auto" />
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
      {creatingProject && <CreateProjectDialog onClose={() => setCreatingProject(false)} onCreated={(project) => navigate(`/projects/${project.id}`, { flushSync: true })} />}

      <RenameDialog session={renaming} onClose={() => setRenaming(null)} onSave={(title) => rename(renaming!.id, title)} />

      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('nav.deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('nav.deleteDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const s = deleting
                setDeleting(null)
                if (!s) return
                remove(s.id)
                  .then(() => {
                    if (pathname === `/sessions/${s.id}`) void navigate('/', { replace: true, flushSync: true })
                  })
                  .catch((err: unknown) => notifyError(err, t('nav.deleteFailed')))
              }}
            >
              {t('nav.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Sidebar>
  )
}

function SessionSidebarItem({ session: s, pathname, onRename, onDelete }: { session: SessionSummary; pathname: string; onRename(): void; onDelete(): void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const status = useSessions(state => sessionDisplayStatus(s.status, !!state.views[s.id]?.ask, !!state.views[s.id]?.question, state.attention[s.id]))
  const to = `/sessions/${s.id}`
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={pathname === to} render={<NavLink to={to} onClick={event => {
        // 保留修饰键和中键的链接行为；普通点击立即切换，不被 token 更新抢占。
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        void navigate(to, { flushSync: true, replace: location.pathname === to && !location.search && !location.hash })
      }} />} title={s.cwd}>
        <span className="min-w-0 flex-1 truncate">{sessionLabel(s, t('nav.newSession'))}</span>
        <SessionStatusBadge status={status} compact />
      </SidebarMenuButton>
      <DropdownMenu>
        <DropdownMenuTrigger render={<SidebarMenuAction showOnHover aria-label={t('nav.rename')} />}>
          <HugeiconsIcon icon={MoreHorizontalIcon} size={16} />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start" className="sidebar-popup">
          <DropdownMenuItem onClick={onRename}>
            <HugeiconsIcon icon={Edit02Icon} size={16} />
            {t('nav.rename')}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void host.revealInFolder(s.cwd)}>
            <HugeiconsIcon icon={FolderOpenIcon} size={16} />
            {t('nav.revealWorkspace')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" disabled={s.status === 'running'} onClick={onDelete}>
            <HugeiconsIcon icon={Delete02Icon} size={16} />
            {t('nav.delete')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  )
}

function RenameDialog({ session, onClose, onSave }: { session: SessionSummary | null; onClose: () => void; onSave: (title: string) => Promise<void> }) {
  const { t } = useTranslation()
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const open = session !== null
  // 受控打开：每次换会话就把当前标题填进去
  useEffect(() => {
    if (session) setTitle(sessionLabel(session, t('nav.newSession')))
  }, [session, t])
  const submit = async () => {
    const v = title.trim()
    if (!v || !session) return
    setBusy(true)
    try {
      await onSave(v)
      onClose()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('nav.renameTitle')}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
          className="flex flex-col gap-4"
        >
          <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy || !title.trim()}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
