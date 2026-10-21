/**
 * [INPUT]: 依赖会话与项目投影、SidebarBrand、SidebarSearch、DeviceSwitcher、SidebarUserMenu、名称表单、⌘K 搜索请求和壳层传入的宽度保存回调。
 * [OUTPUT]: 提供设备切换、会话与项目搜索、会话导航、项目操作、批量选择，底部账号卡片，以及右缘手柄的点击折叠与拖动调宽。
 * [POS]: 工作台侧栏组合层；品牌展示、搜索框、底部账号卡片与项目名称表单由子组件承担。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { NavLink, useLocation, useNavigate } from 'react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  AiBeautifyIcon,
  Alert02Icon,
  Archive02Icon,
  ArchiveRestoreIcon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  BubbleChatIcon,
  Cancel01Icon,
  CheckmarkSquare02Icon,
  Delete02Icon,
  Edit02Icon,
  Folder01Icon,
  FolderAddIcon,
  FolderOpenIcon,
  MoreHorizontalIcon,
  NoteEditIcon,
  PinIcon,
  PinOffIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons'
import { SidebarBrand } from './SidebarBrand'
import { SidebarSearch } from './SidebarSearch'
import { useSearchable, useSidebarSearch } from './sidebar-search'
import { DeviceSwitcher } from './DeviceSwitcher'
import { NameDialog } from './NameDialog'
import { SidebarUserMenu } from './SidebarUserMenu'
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
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from '@monkeyai/ui/components/sidebar'
import { cn } from '@monkeyai/ui/lib/utils'
import { useSessions, type SessionSummary } from '@/features/sessions/store'
import { badgeOrder, hasPendingStyleChoice, rollupBadgeStatus, sessionBadgeStatus, type DisplayStatus } from '@/features/sessions/session-status'
import { hasRunningAgents } from '@/features/sessions/attention'
import { SessionStatusBadge } from '@/features/sessions/SessionStatus'
import { groupSessions, isArchived, projectTasks, splitByProject, type ProjectFolder, type TimeGroupKey } from '@/features/sessions/session-groups'
import type { Project, SessionDeleteOptions } from '@monkeyai/protocol'
import { useProjects } from '@/features/projects/store'
import { CreateProjectDialog } from '@/features/projects/CreateProjectDialog'
import { ProjectSortMenu } from '@/features/projects/ProjectSortMenu'
import { RelocateProjectDialog } from '@/features/projects/RelocateProjectDialog'
import { host } from '@/services/host'
import { HotkeyHint } from '@/shared/hotkeys/Shortcut'
import { isMac, shortcutKeys, useHotkeyBinding } from '@/shared/hotkeys/useHotkey'
import { notifyError } from '@/shared/notify-error'
import { SIDEBAR_WIDTH_MAX, SIDEBAR_WIDTH_MIN } from '@/shared/prefs/store'
import { useListReorder } from '@/shared/ui/useListReorder'
import { ListDropIndicator } from '@/shared/ui/ListDropIndicator'
import { pointAnchor } from '@/shared/ui/pointAnchor'
import './sidebar.css'

export const sessionLabel = (s: { title: string; cwd: string; id: string; isDefaultWorkspace?: boolean }, fallback = '') =>
  s.title || (s.isDefaultWorkspace ? fallback : s.cwd.split('/').pop() || s.id)

/** 执行中的会话不能删除，也就不能被选中 */
const selectable = (s: SessionSummary) => s.status !== 'running'

const EMPTY_SELECTION: ReadonlySet<string> = new Set()

// 侧栏宽度由壳层保存：右缘手柄拖完把像素宽度交给 onResize，壳层写偏好并通过 --sidebar-width 应用回来
export function AppSidebar({ onResize }: { onResize?: (width: number) => void } = {}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const sessions = useSessions((s) => s.sessions)
  const ready = useSessions((s) => s.ready)
  const projects = useProjects((s) => s.projects)
  const projectsLoaded = useProjects((s) => s.loaded)
  const projectsError = useProjects((s) => s.error)
  const loadProjects = useProjects((s) => s.load)
  const setExpanded = useProjects((s) => s.setExpanded)
  const moveProject = useProjects((s) => s.move)
  const setSort = useProjects((s) => s.setSort)
  const renameProject = useProjects((s) => s.rename)
  const removeProject = useProjects((s) => s.remove)
  const [creatingProject, setCreatingProject] = useState(false)
  const [renamingProject, setRenamingProject] = useState<Project | null>(null)
  const [relocatingProject, setRelocatingProject] = useState<Project | null>(null)
  const [removingProject, setRemovingProject] = useState<Project | null>(null)
  useEffect(() => {
    if (ready && !projectsLoaded && !projectsError) void loadProjects()
  }, [ready, projectsLoaded, projectsError, loadProjects])
  const rename = useSessions((s) => s.rename)
  const remove = useSessions((s) => s.remove)
  const removeMany = useSessions((s) => s.removeMany)
  const setPinned = useSessions((s) => s.setPinned)
  const setArchived = useSessions((s) => s.setArchived)
  const [query, setQuery] = useState('')
  // 两样都没有时没什么可搜，放大镜收起，搜索词一并清掉，免得过滤停在那里却没处清
  const searchable = useSearchable()
  // 搜索平时不占一行：品牌行右端一个放大镜，点它或按 ⌘K，品牌行原地换成搜索框，列表原地过滤
  const [searching, setSearching] = useState(false)
  const searchInput = useRef<HTMLInputElement>(null)
  const searchToggle = useRef<HTMLButtonElement>(null)
  // 只在打开的那一下聚焦：侧栏跨过窄窗口断点、抽屉重开时搜索框会重新挂载，那时不能把焦点从别处抢过来
  const focusSearch = useRef(false)
  // Esc 或 ✕ 收起后焦点回到打开搜索之前的地方（比如按 ⌘K 时正在打字的输入框），那里去不了就落在放大镜上
  const searchReturnFocus = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (searchable) return
    setQuery('')
    setSearching(false)
  }, [searchable])
  useEffect(() => {
    if (!searching || !focusSearch.current) return
    focusSearch.current = false
    searchInput.current?.focus()
  }, [searching])
  const openSearch = () => {
    if (searching) {
      searchInput.current?.focus()
      searchInput.current?.select()
      return
    }
    searchReturnFocus.current = document.activeElement as HTMLElement | null
    focusSearch.current = true
    setSearching(true)
  }
  /** restoreFocus 由搜索框决定：焦点还在它里面时才还回去，已经去了别处就不动 */
  const closeSearch = (restoreFocus: boolean) => {
    const back = searchReturnFocus.current
    // 用完就放掉：侧栏一直挂着，留着引用会让已经关掉的页面整棵 DOM 都回收不了
    searchReturnFocus.current = null
    if (!restoreFocus) {
      setSearching(false)
      setQuery('')
      return
    }
    flushSync(() => {
      setSearching(false)
      setQuery('')
    })
    const toggle = searchToggle.current
    // 窄窗口里侧栏是抽屉，打开前的焦点在遮罩后面，还过去键盘就落到看不见的地方；只还给同一层里的元素
    const reachable = back?.isConnected && back !== document.body && back.closest('[role="dialog"]') === toggle?.closest('[role="dialog"]')
    ;(reachable ? back : toggle)?.focus()
  }
  // ⌘K 注册在 GlobalHotkeys，每按一次这里收到一次请求；挂载之前的请求不算
  const searchRequests = useSidebarSearch((s) => s.requests)
  const seenSearchRequests = useRef(searchRequests)
  useEffect(() => {
    if (searchRequests === seenSearchRequests.current) return
    seenSearchRequests.current = searchRequests
    if (searchable) openSearch()
  }, [searchRequests])
  // 默认键被用户给别的动作占了时搜索没有键，提示里就不写
  const searchKeys = shortcutKeys(useHotkeyBinding('searchSessions')).join(isMac ? '' : '+')
  const [renaming, setRenaming] = useState<SessionSummary | null>(null)
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [archivedOpen, setArchivedOpen] = useState(false)
  // 置顶组、归档组里的项目文件夹默认折叠，搜索时自动展开；展开状态按“组:项目”记在内存里
  const [expandedFolders, setExpandedFolders] = useState<ReadonlySet<string>>(EMPTY_SELECTION)
  // 多选：⌘/Ctrl 点击切换、Shift 点击从上次点的那条选到这条；有选中时底部出现操作条
  const [selected, setSelected] = useState<ReadonlySet<string>>(EMPTY_SELECTION)
  const [lastPicked, setLastPicked] = useState<string | null>(null)
  const [confirmingMany, setConfirmingMany] = useState(false)
  const [deletingMany, setDeletingMany] = useState(false)
  // 普通对话的工作区是 runtime 专为它建的，删会话时默认保留，勾选才一起删；弹窗一关就回到不勾
  const [deleteWorkspace, setDeleteWorkspace] = useState(false)
  const [flagging, setFlagging] = useState(false)
  // 会话和项目的右键菜单整栏共用一份，右键时记下落在哪一行、落点在哪；不每行各挂一个，几百条会话时开销会翻倍
  const [rowMenu, setRowMenu] = useState<{ kind: 'session' | 'project'; id: string; x: number; y: number } | null>(null)
  const [rowMenuOpen, setRowMenuOpen] = useState(false)
  // 触屏长按弹出菜单后，松手时浏览器可能再补一次点击；吞掉它，免得顺手打开会话或折叠项目。
  // 之后任何一次新的按下或按键都是新手势：不管落在列表、顶部、底部、弹出菜单还是侧栏外，都不再吞
  const swallowClick = useRef(false)
  useEffect(() => {
    const reset = () => { swallowClick.current = false }
    window.addEventListener('pointerdown', reset, true)
    window.addEventListener('keydown', reset, true)
    return () => {
      window.removeEventListener('pointerdown', reset, true)
      window.removeEventListener('keydown', reset, true)
    }
  }, [])
  const menuOpenFor = (kind: 'session' | 'project', id: string) => rowMenuOpen && rowMenu?.kind === kind && rowMenu.id === id
  // 只接管会话行和项目标题；落在别处（分组标题、空白处）就放行，全局编辑菜单照常处理
  const openRowMenu = (event: ReactMouseEvent<HTMLElement>) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-context-session], [data-context-project]') : null
    if (!row || !event.currentTarget.contains(row)) return
    event.preventDefault()
    const session = row.dataset.contextSession
    setRowMenu({ kind: session ? 'session' : 'project', id: session ?? row.dataset.contextProject!, x: event.clientX, y: event.clientY })
    setRowMenuOpen(true)
    if ((event.nativeEvent as PointerEvent).pointerType === 'touch') swallowClick.current = true
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? sessions.filter((s) => sessionLabel(s, t('nav.newSession')).toLowerCase().includes(q) || s.cwd.toLowerCase().includes(q)) : sessions
  }, [sessions, query, t])
  const groups = useMemo(() => groupSessions(filtered, (session) => projects.some((project) => project.id === session.projectId)), [filtered, projects])
  const projectRows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return projects
      .filter((project) => !q || (project.name + ' ' + project.cwd).toLowerCase().includes(q) || filtered.some((session) => session.projectId === project.id))
      .map((project) => {
        const active = pathname === `/projects/${project.id}` || sessions.some((session) => session.projectId === project.id && pathname === `/sessions/${session.id}`)
        // 记录过的展开状态按账号保存在项目里；没记录过的项目只在包含当前页面时展开
        const expanded = project.expanded ?? active
        const nameMatches = (project.name + ' ' + project.cwd).toLowerCase().includes(q)
        const tasks = projectTasks(nameMatches ? sessions : filtered, project.id, project.sort)
        return { project, active, expanded, open: expanded || Boolean(q), tasks }
      })
  }, [projects, query, filtered, sessions, pathname])
  // 搜索时归档组自动展开，命中的归档会话才看得见
  const showArchived = archivedOpen || Boolean(query.trim())
  const byId = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions])
  // 归档组跨项目、又不常看，属于项目的收进文件夹才知道来自哪里；置顶组是常用入口，直接平铺
  const archivedTree = useMemo(() => splitByProject(groups.archived, projects), [groups.archived, projects])
  const folderOpen = (key: string) => expandedFolders.has(key) || Boolean(query.trim())
  const toggleFolder = (key: string) =>
    setExpandedFolders((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  // 折叠的项目和归档文件夹把其下任务的圆点合成到自己行尾；展开着的交给各自的会话行
  const projectBadges = useBadgeRollups(projectRows.map((row) => (row.open ? [] : row.tasks)))
  const folderBadges = useBadgeRollups(archivedTree.folders.map((folder) => (folderOpen(`archived:${folder.project.id}`) ? [] : folder.items)))
  /** 当前实际显示的会话顺序：置顶、项目下展开的任务、时间分组、展开的归档；Shift 选段按它算 */
  const visibleOrder = useMemo(() => {
    const archived = [
      ...archivedTree.folders.flatMap((folder) => (folderOpen(`archived:${folder.project.id}`) ? folder.items.map((s) => s.id) : [])),
      ...archivedTree.loose.map((s) => s.id),
    ]
    return [
      ...groups.pinned.map((s) => s.id),
      ...projectRows.flatMap((row) => (row.open ? row.tasks.map((s) => s.id) : [])),
      ...groups.time.flatMap((group) => group.items.map((s) => s.id)),
      ...(showArchived ? archived : []),
    ]
  }, [groups, projectRows, showArchived, archivedTree, expandedFolders, query])
  const selectableVisible = useMemo(() => visibleOrder.filter((id) => selectable(byId.get(id)!)), [visibleOrder, byId])

  const clearSelection = () => {
    setSelected(EMPTY_SELECTION)
    setLastPicked(null)
  }
  // 搜索词变化、会话开始运行或被删掉后，看不见或不能删的项不再算选中
  useEffect(() => {
    const allowed = new Set(selectableVisible)
    setSelected((prev) => {
      if (!prev.size) return prev
      const kept = [...prev].filter((id) => allowed.has(id))
      return kept.length === prev.size ? prev : new Set(kept)
    })
  }, [selectableVisible])
  useEffect(() => {
    if (!selected.size) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      event.preventDefault()
      clearSelection()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selected.size])

  const toggle = (session: SessionSummary, range: boolean) => {
    if (!selectable(session)) return
    setSelected((prev) => {
      const next = new Set(prev)
      const from = lastPicked ? visibleOrder.indexOf(lastPicked) : -1
      const to = visibleOrder.indexOf(session.id)
      if (range && from >= 0 && to >= 0 && from !== to) {
        const on = !prev.has(session.id)
        for (const id of visibleOrder.slice(Math.min(from, to), Math.max(from, to) + 1)) {
          if (!selectable(byId.get(id)!)) continue
          if (on) next.add(id)
          else next.delete(id)
        }
        return next
      }
      if (next.has(session.id)) next.delete(session.id)
      else next.add(session.id)
      return next
    })
    setLastPicked(session.id)
  }
  const allSelected = selectableVisible.length > 0 && selectableVisible.every((id) => selected.has(id))
  const selectAll = () => setSelected(allSelected ? EMPTY_SELECTION : new Set(selectableVisible))
  const selectedSessions = useMemo(() => [...selected].flatMap((id) => byId.get(id) ?? []), [selected, byId])
  // 待删的里有普通对话才出现“同时删除工作区”的勾选；项目和文件夹会话用的是用户自己的目录，从不删
  const deleteOpen = deleting !== null || confirmingMany
  const deleteHasWorkspace = confirmingMany ? selectedSessions.some((s) => s.isDefaultWorkspace) : deleting?.isDefaultWorkspace === true
  useEffect(() => { if (!deleteOpen) setDeleteWorkspace(false) }, [deleteOpen])
  // 批量置顶/归档按“是否已全部如此”决定方向：全部已置顶就取消置顶，否则全部置顶
  const allPinned = selectedSessions.length > 0 && selectedSessions.every((s) => s.pinned && !isArchived(s))
  const allArchived = selectedSessions.length > 0 && selectedSessions.every(isArchived)
  const flagSelected = (apply: (session: SessionSummary) => Promise<void>, failedKey: string) => {
    const targets = selectedSessions
    if (!targets.length) return
    setFlagging(true)
    void Promise.allSettled(targets.map(apply))
      .then((results) => {
        const failed = results.filter((result) => result.status === 'rejected').length
        if (failed) notifyError(new Error(t('nav.flagsPartialFailed', { failed, total: targets.length })), t(failedKey))
        else clearSelection()
      })
      .finally(() => setFlagging(false))
  }

  const deleteSelected = (options: SessionDeleteOptions) => {
    setConfirmingMany(false)
    const ids = [...selected].filter((id) => byId.has(id) && selectable(byId.get(id)!))
    if (!ids.length) return
    // 当前打开的会话在其中时先离开，避免会话页在删除过程中读到空态
    const current = pathname.startsWith('/sessions/') ? decodeURIComponent(pathname.slice('/sessions/'.length)) : null
    if (current && ids.includes(current)) void navigate('/', { replace: true, flushSync: true })
    setDeletingMany(true)
    removeMany(ids, options)
      .then((result) => {
        if (!result) return
        // 失败的仍在列表里并保持选中，成功的随列表消失
        if (result.failed.length) notifyError(new Error(t('nav.deletePartialFailed', { deleted: result.deleted.length, failed: result.failed.length })), t('nav.deleteFailed'))
        else clearSelection()
      })
      .catch((err: unknown) => notifyError(err, t('nav.deleteFailed')))
      .finally(() => setDeletingMany(false))
  }

  /** 项目顺序：插到 beforeId 前面，null 是末尾；失败重新读一次列表把乐观顺序纠正回来 */
  const reorderProject = (id: string, beforeId: string | null) => {
    if (beforeId === id) return
    void moveProject(id, beforeId).catch((err: unknown) => {
      notifyError(err, t('projects.moveFailed'))
      void loadProjects()
    })
  }
  const projectReorder = useListReorder({ ids: projectRows.map(({ project }) => project.id), onMove: reorderProject })

  const sessionMenu = (s: SessionSummary) => {
    const archived = isArchived(s)
    return (
      <>
        <DropdownMenuItem onClick={() => setRenaming(s)}>
          <HugeiconsIcon icon={Edit02Icon} size={16} />
          {t('nav.rename')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => void host.revealInFolder(s.cwd)}>
          <HugeiconsIcon icon={FolderOpenIcon} size={16} />
          {t('nav.revealWorkspace')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {!archived && (
          <DropdownMenuItem onClick={() => void setPinned(s.id, !s.pinned).catch((err: unknown) => notifyError(err, t('nav.pinFailed')))}>
            <HugeiconsIcon icon={s.pinned ? PinOffIcon : PinIcon} size={16} />
            {t(s.pinned ? 'nav.unpin' : 'nav.pin')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => void setArchived(s.id, !archived).catch((err: unknown) => notifyError(err, t('nav.archiveFailed')))}>
          <HugeiconsIcon icon={archived ? ArchiveRestoreIcon : Archive02Icon} size={16} />
          {t(archived ? 'nav.unarchive' : 'nav.archive')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!selectable(s)} title={t('nav.selectHint')} onClick={() => toggle(s, false)}>
          <HugeiconsIcon icon={CheckmarkSquare02Icon} size={16} />
          {t(selected.has(s.id) ? 'nav.deselect' : 'nav.selectMore')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" disabled={!selectable(s)} onClick={() => setDeleting(s)}>
          <HugeiconsIcon icon={Delete02Icon} size={16} />
          {t('nav.delete')}
        </DropdownMenuItem>
      </>
    )
  }

  const renderSession = (session: SessionSummary) => (
    <SessionSidebarItem
      key={session.id}
      session={session}
      pathname={pathname}
      selected={selected.has(session.id)}
      selecting={selected.size > 0}
      menuOpen={menuOpenFor('session', session.id)}
      menu={sessionMenu(session)}
      onSelect={(range) => toggle(session, range)}
    />
  )

  /** 归档组跨项目：属于项目的会话收进可折叠的项目文件夹，其余直接列出 */
  const renderArchived = ({ folders, loose }: { folders: ProjectFolder<{ id: string; name: string; cwd: string }>[]; loose: SessionSummary[] }) => (
    <SidebarMenu>
      {folders.map(({ project, items }, index) => {
        const key = `archived:${project.id}`
        const open = folderOpen(key)
        const badge = folderBadges[index]
        return (
          <SidebarMenuItem key={project.id} className="sidebar-folder">
            <SidebarMenuButton aria-expanded={open} title={[project.cwd, badge?.summary].filter(Boolean).join('\n')} className="sidebar-folder-toggle" onClick={() => toggleFolder(key)}>
              <HugeiconsIcon icon={open ? FolderOpenIcon : Folder01Icon} size={13} strokeWidth={1.5} />
              <span className="truncate">{project.name}</span>
            </SidebarMenuButton>
            {badge && <span className="sidebar-status"><SessionStatusBadge status={badge.status} compact pulse /></span>}
            {open && <SidebarMenu className="sidebar-folder-tasks w-auto">{items.map((session) => renderSession(session))}</SidebarMenu>}
          </SidebarMenuItem>
        )
      })}
      {loose.map((session) => renderSession(session))}
    </SidebarMenu>
  )

  const groupLabel: Record<TimeGroupKey, string> = {
    today: t('nav.today'),
    yesterday: t('nav.yesterday'),
    week: t('nav.week'),
    older: t('nav.older'),
  }
  const nothingMatches = Boolean(query.trim()) && groups.pinned.length === 0 && groups.time.length === 0 && groups.archived.length === 0 && projectRows.length === 0

  // ⋯ 下拉和右键菜单是同一份条目
  const projectMenu = (project: Project) => (
    <>
      <DropdownMenuItem onClick={() => navigate(`/projects/${project.id}`, { flushSync: true })}>
        <HugeiconsIcon icon={NoteEditIcon} size={16} />
        {t('projects.newTask')}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => void host.revealInFolder(project.cwd)}>
        <HugeiconsIcon icon={FolderOpenIcon} size={16} />
        {t('nav.revealWorkspace')}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => setRenamingProject(project)}>
        <HugeiconsIcon icon={Edit02Icon} size={16} />
        {t('nav.rename')}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => setRelocatingProject(project)}>
        <HugeiconsIcon icon={Folder01Icon} size={16} />
        {t('projects.relocate')}
      </DropdownMenuItem>
      <DropdownMenuItem variant="destructive" onClick={() => setRemovingProject(project)}>
        <HugeiconsIcon icon={Delete02Icon} size={16} />
        {t('projects.remove')}
      </DropdownMenuItem>
    </>
  )
  // 右键的那一行可能已经删掉了，找不到就不弹
  const menuSession = rowMenu?.kind === 'session' ? byId.get(rowMenu.id) : undefined
  const menuProject = rowMenu?.kind === 'project' ? projects.find((project) => project.id === rowMenu.id) : undefined

  return (
    <Sidebar collapsible="icon" expandOnHover className="app-sidebar">
      <SidebarBrand search={searching && <SidebarSearch ref={searchInput} value={query} onChange={setQuery} onClose={closeSearch} />}>
        {searchable && (
          <Button ref={searchToggle} variant="ghost" size="icon-sm" className="sidebar-search-toggle" aria-label={t('nav.search')} title={searchKeys ? `${t('nav.search')} (${searchKeys})` : t('nav.search')} onClick={openSearch}>
            <HugeiconsIcon icon={Search01Icon} strokeWidth={2} />
          </Button>
        )}
      </SidebarBrand>
      <DeviceSwitcher />

      {/* 新建会话固定在列表上方，不跟着会话列表滚走 */}
      <SidebarGroup className="sidebar-section sidebar-navigation gap-1">
        <SidebarGroupContent>
          <Button className="sidebar-compose w-full justify-start" variant="outline" size="sm" onClick={() => navigate('/', { flushSync: true })}>
            <HugeiconsIcon icon={NoteEditIcon} size={16} strokeWidth={1.6} />
            <span>{t('nav.newSession')}</span>
            <HotkeyHint id="newSession" className="ml-auto" />
          </Button>
        </SidebarGroupContent>
      </SidebarGroup>

      <SidebarContent
        className="sidebar-content"
        onContextMenu={openRowMenu}
        onClickCapture={(event) => {
          if (!swallowClick.current) return
          swallowClick.current = false
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        {groups.pinned.length > 0 && (
          <SidebarGroup className="sidebar-section">
            <SidebarGroupLabel>{t('nav.pinned')}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>{groups.pinned.map((session) => renderSession(session))}</SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        <SidebarGroup className="sidebar-section sidebar-project-section">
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
            <SidebarMenu className="sidebar-projects" {...projectReorder.listProps}>
              {projectRows.map(({ project, active, expanded, open, tasks }, position) => (
                  <SidebarMenuItem
                    key={project.id}
                    className="sidebar-project"
                    {...projectReorder.itemProps(project.id)}
                  >
                    <ListDropIndicator placement={projectReorder.placement(project.id)} />
                    <SidebarMenuButton
                      title={[project.missing ? t('projects.missingHint', { cwd: project.cwd }) : project.cwd, projectBadges[position]?.summary].filter(Boolean).join('\n')}
                      aria-expanded={open}
                      data-context-project={project.id}
                      data-menu-open={menuOpenFor('project', project.id) || undefined}
                      {...projectReorder.handleProps(project.id)}
                      onClick={() => void setExpanded(project.id, !expanded).catch((err: unknown) => notifyError(err))}
                      className={cn('sidebar-project-toggle', active && 'font-medium', project.missing && 'is-missing')}
                    >
                      <HugeiconsIcon icon={open ? ArrowDown01Icon : ArrowRight01Icon} size={12} strokeWidth={1.6} />
                      {/* 文件夹是在应用之外消失的，侧栏照常可点就只会让人一路点到发消息才失败 */}
                      <HugeiconsIcon icon={project.missing ? Alert02Icon : FolderOpenIcon} size={15} strokeWidth={1.5} />
                      <span className={cn('sidebar-title', project.missing && 'text-muted-foreground')}><span>{project.name}</span></span>
                    </SidebarMenuButton>
                    {/* 折叠时行尾槽位里是其下任务合成的圆点；和会话行一样，悬停时让位给排序和 ⋯ */}
                    {projectBadges[position] && <span className="sidebar-status"><SessionStatusBadge status={projectBadges[position].status} compact pulse /></span>}
                    <ProjectSortMenu project={project} onChange={(sort) => void setSort(project.id, sort).catch((err: unknown) => notifyError(err, t('projects.sort.failed')))} />
                    <DropdownMenu>
                      <DropdownMenuTrigger render={<SidebarMenuAction showOnHover className="sidebar-project-action" aria-label={t('projects.optionsFor', { name: project.name })} title={t('projects.options')} />}>
                        <HugeiconsIcon icon={MoreHorizontalIcon} size={16} />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent side="right" align="start" className="sidebar-popup">
                        {projectMenu(project)}
                      </DropdownMenuContent>
                    </DropdownMenu>
                    {project.missing && (
                      <button
                        type="button"
                        className="sidebar-project-missing"
                        title={t('projects.missingHint', { cwd: project.cwd })}
                        onClick={() => setRelocatingProject(project)}
                      >
                        {t('projects.missingAction')}
                      </button>
                    )}
                    {open && tasks.length > 0 && <SidebarMenu className="sidebar-project-tasks w-auto border-l border-sidebar-border" data-position={position}>{tasks.map((session) => renderSession(session))}</SidebarMenu>}
                  </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {sessions.length === 0 && projects.length === 0 && <p className="sidebar-empty px-4 py-2 text-xs text-muted-foreground">{t('nav.noSessions')}</p>}
        {nothingMatches && <p className="sidebar-empty px-4 py-2 text-xs text-muted-foreground">{t('nav.noMatch')}</p>}

        {groups.time.map((group) => (
          <SidebarGroup key={group.key} className="sidebar-section">
            <SidebarGroupLabel>{groupLabel[group.key]}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>{group.items.map((session) => renderSession(session))}</SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}

        {groups.archived.length > 0 && (
          <SidebarGroup className="sidebar-section sidebar-archived">
            <SidebarGroupLabel render={<button type="button" className="sidebar-archived-toggle" aria-expanded={showArchived} title={t('nav.archivedHint')} onClick={() => setArchivedOpen((open) => !open)} />}>
              <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} aria-hidden="true" />
              <span className="ml-1.5">{t('nav.archived')}</span>
            </SidebarGroupLabel>
            {showArchived && (
              <SidebarGroupContent>
                {renderArchived(archivedTree)}
              </SidebarGroupContent>
            )}
          </SidebarGroup>
        )}
      </SidebarContent>

      <SidebarFooter>
        {selected.size > 0 && (
          <div className="sidebar-selection-bar" role="toolbar" aria-label={t('nav.selection')}>
            <span className="sidebar-selection-count" aria-live="polite">
              {t('nav.selectedCount', { count: selected.size })}
            </span>
            <Button type="button" variant="ghost" size="icon-xs" disabled={deletingMany || flagging} aria-label={t(allSelected ? 'nav.selectNone' : 'nav.selectAll')} title={t(allSelected ? 'nav.selectNone' : 'nav.selectAll')} onClick={selectAll}>
              <HugeiconsIcon icon={CheckmarkSquare02Icon} size={15} strokeWidth={1.6} />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" disabled={deletingMany || flagging} aria-label={t(allPinned ? 'nav.unpin' : 'nav.pin')} title={t(allPinned ? 'nav.unpin' : 'nav.pin')} onClick={() => flagSelected((s) => setPinned(s.id, !allPinned), 'nav.pinFailed')}>
              <HugeiconsIcon icon={allPinned ? PinOffIcon : PinIcon} size={15} strokeWidth={1.6} />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" disabled={deletingMany || flagging} aria-label={t(allArchived ? 'nav.unarchive' : 'nav.archive')} title={t(allArchived ? 'nav.unarchive' : 'nav.archive')} onClick={() => flagSelected((s) => setArchived(s.id, !allArchived), 'nav.archiveFailed')}>
              <HugeiconsIcon icon={allArchived ? ArchiveRestoreIcon : Archive02Icon} size={15} strokeWidth={1.6} />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" className="text-destructive hover:text-destructive" disabled={deletingMany || flagging} aria-label={t('nav.delete')} title={t('nav.delete')} onClick={() => setConfirmingMany(true)}>
              <HugeiconsIcon icon={Delete02Icon} size={15} strokeWidth={1.6} />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" disabled={deletingMany || flagging} aria-label={t('common.cancel')} title={t('common.cancel')} onClick={clearSelection}>
              <HugeiconsIcon icon={Cancel01Icon} size={15} strokeWidth={1.6} />
            </Button>
          </div>
        )}
        {/* 积分入口不再放在侧栏；积分页仍在设置对话框里 */}
        <SidebarUserMenu />
      </SidebarFooter>
      {/* 右缘手柄：点击折叠或展开，拖动调宽；宽度范围和偏好校验用同一对常量 */}
      <SidebarRail onResize={onResize} minWidth={SIDEBAR_WIDTH_MIN} maxWidth={SIDEBAR_WIDTH_MAX} aria-label={t('nav.sidebarRail')} title={t('nav.sidebarRail')} />
      <DropdownMenu open={rowMenuOpen && Boolean(menuSession || menuProject)} onOpenChange={(open) => setRowMenuOpen(open)}>
        <DropdownMenuContent anchor={rowMenu ? pointAnchor(rowMenu.x, rowMenu.y) : undefined} side="bottom" align="start" sideOffset={2} className="sidebar-popup">
          {menuSession ? sessionMenu(menuSession) : menuProject ? projectMenu(menuProject) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {creatingProject && <CreateProjectDialog onClose={() => setCreatingProject(false)} onCreated={(project) => navigate(`/projects/${project.id}`, { flushSync: true })} />}
      {relocatingProject && <RelocateProjectDialog project={relocatingProject} onClose={() => setRelocatingProject(null)} />}

      <RenameDialog session={renaming} onClose={() => setRenaming(null)} onSave={(title) => rename(renaming!.id, title)} />
      <NameDialog
        title={t('projects.renameTitle')}
        value={renamingProject?.name ?? ''}
        open={renamingProject !== null}
        onClose={() => setRenamingProject(null)}
        onSave={(name) => renameProject(renamingProject!.id, name)}
      />
      <AlertDialog open={removingProject !== null} onOpenChange={(open) => !open && setRemovingProject(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('projects.removeTitle', { name: removingProject?.name ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('projects.removeDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const project = removingProject
                setRemovingProject(null)
                if (!project) return
                // 项目页正打开着这个项目时先离开，页面读不到项目会报“项目不存在”
                if (pathname === `/projects/${project.id}`) void navigate('/', { replace: true, flushSync: true })
                removeProject(project.id).catch((err: unknown) => notifyError(err, t('projects.removeFailed')))
              }}
            >
              {t('projects.remove')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (open) return
          setDeleting(null)
          setConfirmingMany(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmingMany ? t('nav.deleteManyTitle', { count: selected.size }) : t('nav.deleteTitle')}</AlertDialogTitle>
            {/* 有普通对话时文案不再说“文件不受影响”，由下面的勾选决定工作区去留；只有项目和文件夹会话时照旧说明目录不动 */}
            <AlertDialogDescription>{t(confirmingMany ? (deleteHasWorkspace ? 'nav.deleteManyWorkspaceDesc' : 'nav.deleteManyDesc') : deleteHasWorkspace ? 'nav.deleteWorkspaceDesc' : 'nav.deleteDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          {deleteHasWorkspace && (
            <label className="flex cursor-pointer items-center gap-2 text-sm select-none">
              <Checkbox checked={deleteWorkspace} onCheckedChange={(checked) => setDeleteWorkspace(checked === true)} />
              {t(confirmingMany ? 'nav.deleteManyWorkspaceOption' : 'nav.deleteWorkspaceOption')}
            </label>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const options: SessionDeleteOptions = { deleteWorkspace }
                if (confirmingMany) {
                  deleteSelected(options)
                  return
                }
                const s = deleting
                setDeleting(null)
                if (!s) return
                remove(s.id, options)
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

type SessionsSnapshot = ReturnType<typeof useSessions.getState>

/** 会话行圆点的来源：持久化状态、挂着的审批或提问、还没看过的结果 */
const badgeOf = (s: SessionSummary, state: SessionsSnapshot) => {
  const view = state.views[s.id]
  return sessionBadgeStatus(s.status, !!view?.ask, !!view?.question || hasPendingStyleChoice(view?.toolCalls), state.attention[s.id], hasRunningAgents(view))
}

interface BadgeRollup {
  status: DisplayStatus
  /** 悬停说明：每种状态各有几个，按紧急程度排 */
  summary: string
}

/**
 * 每组会话合成一个圆点，给折叠的项目和归档文件夹用；传空数组表示这组展开着，圆点已经在各自的会话行上。
 * 订阅结果编码成一串计数，内容没变就不重渲染。
 */
function useBadgeRollups(groups: SessionSummary[][]): (BadgeRollup | null)[] {
  const { t } = useTranslation()
  const encoded = useSessions((state) => groups.map((sessions) => {
    const rollup = rollupBadgeStatus(sessions.map((s) => badgeOf(s, state)))
    return rollup ? badgeOrder.map((status) => rollup.counts[status] ?? 0).join(',') : ''
  }).join(';'))
  return useMemo(() => encoded.split(';').map((entry) => {
    if (!entry) return null
    const counts = entry.split(',').map(Number)
    const status = badgeOrder[counts.findIndex((count) => count > 0)]
    if (!status) return null
    const summary = badgeOrder
      .flatMap((candidate, index) => (counts[index] ? [t('projects.statusCount', { count: counts[index], label: t(`status.${candidate}`) })] : []))
      .join(t('errors.listSeparator'))
    return { status, summary }
  }), [encoded, t])
}

function SessionSidebarItem({ session: s, pathname, selected, selecting, menuOpen, menu, onSelect }: {
  session: SessionSummary
  pathname: string
  selected: boolean
  /** 已经有选中项：普通点击也切换选中，不再打开会话 */
  selecting: boolean
  /** 侧栏共用的右键菜单正开在这一行上 */
  menuOpen: boolean
  /** ⋯ 里的条目，和右键菜单是同一份 */
  menu: ReactNode
  onSelect(range: boolean): void
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const status = useSessions(state => badgeOf(s, state))
  const to = `/sessions/${s.id}`
  const archived = isArchived(s)
  const label = sessionLabel(s, t('nav.newSession'))
  return (
    <SidebarMenuItem className="sidebar-session" data-context-session={s.id} data-menu-open={menuOpen || undefined}>
      <SidebarMenuButton isActive={pathname === to} data-selected={selected || undefined} data-archived={archived || undefined} render={<NavLink to={to}
        // Shift 点击时不让浏览器选中文字
        onMouseDown={event => { if (event.shiftKey) event.preventDefault() }}
        onClick={event => {
          if (event.defaultPrevented || event.button !== 0 || event.altKey) return
          event.preventDefault()
          // ⌘/Ctrl 点击切换选中，Shift 点击选一段；已经有选中项时普通点击也切换。都不打开会话。
          // 执行中的会话选不了，照常打开。没有选中项时普通点击立即切换页面，不被 token 更新抢占。
          if (event.metaKey || event.ctrlKey || event.shiftKey || (selecting && selectable(s))) {
            onSelect(event.shiftKey)
            return
          }
          void navigate(to, { flushSync: true, replace: location.pathname === to && !location.search && !location.hash })
        }} />} title={s.cwd}>
        <span className="inline-flex size-3.5 shrink-0 items-center justify-center" aria-hidden="true">
          <HugeiconsIcon icon={s.design ? AiBeautifyIcon : BubbleChatIcon} size={14} strokeWidth={1.6} className="text-muted-foreground" />
        </span>
        <span className="sidebar-title"><span>{label}</span></span>
      </SidebarMenuButton>
      {/* 状态点和 ⋯ 共用行尾同一个槽位：平时是状态点，鼠标浮上来或菜单展开时换成 ⋯。
          槽位由 CSS 常驻留出，所以有没有状态点，标题的右边缘都在同一条线上。 */}
      {status && <span className="sidebar-status"><SessionStatusBadge status={status} compact pulse /></span>}
      <DropdownMenu>
        <DropdownMenuTrigger render={<SidebarMenuAction showOnHover aria-label={t('nav.rename')} />}>
          <HugeiconsIcon icon={MoreHorizontalIcon} size={16} />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start" className="sidebar-popup">
          {menu}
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
  const submit = async (value: string) => {
    if (!session) return
    setBusy(true)
    try {
      await onSave(value)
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
            if (title.trim()) void submit(title.trim())
          }}
          className="flex flex-col gap-4"
        >
          <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
          <DialogFooter>
            {session?.titleSource === 'user' && (
              <Button type="button" variant="ghost" className="sm:mr-auto" disabled={busy} onClick={() => void submit('')}>
                {t('nav.restoreTitle')}
              </Button>
            )}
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
