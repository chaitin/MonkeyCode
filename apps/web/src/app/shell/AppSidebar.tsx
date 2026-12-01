/**
 * [INPUT]: 依赖会话与项目投影、SidebarBrand、SidebarUserMenu、名称表单、搜索弹窗与设备快捷菜单、设置入口和壳层传入的宽度保存回调。
 * [OUTPUT]: 任务列表滚动时显示滚动条，停止 600ms 后隐藏；提供搜索与会话导航，展示执行中、待处理请求与未读结果，折叠项目按优先级汇总文字提醒，远程设计执行置灰但允许只读查看；会话工具由各自页头承载；新建入口使用消息气泡加号图标，仅展示图标与名称，沿用上一个对话所属项目，下方远程连接入口直达设备设置，行尾用系统图标加短名称标出当前设备，本机写「本机」，远程写窗口目标名，认不出系统时只留文字，过长截断并保留完整提示，行尾自身悬停或聚焦时原位显示三点，点击展开设备列表；整行导航入口共用 32px 高、7px 圆角的矩形高亮，点击请求聚焦输入框；SessionSidebarItem 在 20px 槽位内展示当前执行专家，标题与新建会话的文字对齐，通用助理头像 20px，设计与用户头像 16px，兜底不铺底色，悬停时长标题在行内向左滚动，不展示悬浮信息卡，右键与三个点共用 SidebarSessionMenu，按当前对话定位本机请求日志；两种菜单互斥，不随鼠标移动收起，关闭沿用共享菜单交互；归档行右侧按时间实际宽度占位，鼠标停在时间上才换成三个点；提供项目操作、项目标题的圆形三点与右侧创建菜单、批量选择、底部账号卡片与侧栏调宽。调宽手柄只留无障碍名称，不挂 title，避免系统提示盖住主题。
 * 远程连接下方的知识库入口直接打开知识库管理列表。删除确认与侧栏共用窗口的执行设备名称。
 * 标题使用 SidebarTitle，按实际距离加减速滚动，并将关系样式限定到标题节点。
 * 项目上方单列定时任务会话。历史任务按可见区域挂载，跨组共享本次导航的定位请求，归档不追滚；项目开合不重算会话分组与排序，短列表保留开合动画。
 * 设备按连接能力展示任务工作台，云电脑兼容旧提醒。桌面收起时保留搜索和新建，其下依次是远程连接、知识库和受支持的定时任务；空白处悬停预览完整侧栏，不改变固定开合偏好。
 * 折叠列表的留白放在无内边距的裁切层内部，收起后高度归零，不露出首行高亮。项目与归档文件夹共用 15px 开合图标，收起时使用闭合轮廓，展开时使用前盖向右斜开的轮廓，不额外显示展开箭头。归档入口使用同尺寸的新版圆角归档箱，展开时仅盖子向上掀开，箱体保持不动。
 * 固定侧栏与抽屉位于窗口阅读方向的起始边。
 * [POS]: 工作台侧栏组合层；调宽手柄通过 rail 插槽挂在内容裁切层外，位于侧栏与主区间隙。品牌、账号卡片与名称表单由子组件承担，搜索在 SearchDialog 弹窗里。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Alert02Icon,
  Archive02Icon,
  ArchiveRestoreIcon,
  Cancel01Icon,
  CheckmarkSquare02Icon,
  ComputerIcon,
  Clock01Icon,
  Delete02Icon,
  Edit02Icon,
  Folder01Icon,
  Folder02Icon,
  FolderAddIcon,
  FolderOpenIcon,
  LibraryIcon,
  MessageAdd02Icon,
  MoreHorizontalIcon,
  NoteEditIcon,
  PinIcon,
  PinOffIcon,
} from '@hugeicons/core-free-icons'
import { SidebarSessionMenu } from './SidebarSessionMenu'
import { SessionSidebarItem, isSessionSelectable as selectable } from './SessionSidebarItem'
import { SidebarReminder, useBadgeRollups } from './SidebarReminder'
import { SidebarBrand } from './SidebarBrand'
import { SidebarSearchButton } from './SidebarSearchButton'
import type { useSidebarPreview } from './useSidebarPreview'
import { SidebarTitle } from './SidebarTitle'
import { SidebarListCollapse, SidebarSessionList } from './SidebarSessionList'
import { useSidebarSessionGroups } from './useSidebarSessionGroups'
import { NameDialog } from './NameDialog'
import { SidebarUserMenu } from './SidebarUserMenu'
import { DeviceSwitcher } from './DeviceSwitcher'
import { useAuth } from '@/entities/account/store'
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
  useSidebar,
} from '@monkeyai/ui/components/sidebar'
import { cn } from '@monkeyai/ui/lib/utils'
import { useSessions, type SessionSummary } from '@/features/sessions/store'
import { isArchived, sessionLabel, type ProjectFolder, type TimeGroupKey } from '@/features/sessions/session-groups'
import type { Project, SessionDeleteOptions } from '@monkeyai/protocol'
import { useProjects } from '@/features/projects/store'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { CreateProjectDialog } from '@/features/projects/CreateProjectDialog'
import { ProjectSortMenu } from '@/features/projects/ProjectSortMenu'
import { RelocateProjectDialog } from '@/features/projects/RelocateProjectDialog'
import { host, windowTarget } from '@/services/host'
import { DevicePlatformIcon } from '@/shared/DevicePlatformIcon'
import { isMac, shortcutKeys, useHotkeyBinding } from '@/shared/hotkeys/useHotkey'
import { notifyError } from '@/shared/notify-error'
import { SIDEBAR_WIDTH_MAX, SIDEBAR_WIDTH_MIN } from '@/shared/prefs/store'
import { useListReorder } from '@/shared/ui/useListReorder'
import { IconButtonTip } from '@/shared/ui/IconButtonTip'
import { useNewSession } from './useNewSession'
import { clientSessionReads } from '@/services/acp/session-reads'
import { supportsSchedules } from '@/services/acp'
import { ListDropIndicator } from '@/shared/ui/ListDropIndicator'
import { pointAnchor } from '@/shared/ui/pointAnchor'
import './sidebar.css'
import './sidebar-sessions.css'
import './sidebar-compact.css'

const EMPTY_SELECTION: ReadonlySet<string> = new Set()

const KNOWN_PLATFORM = /^(macos|darwin|mac|windows|win32|linux|harmonyos|ohos)$/i

function RemoteDeviceMark({ platform, label }: { platform: string; label: string }) {
  const { t } = useTranslation()
  const accountId = useAuth(s => s.account?.id)
  const mark = (
    <span className="sidebar-remote-device" title={label}>
      {KNOWN_PLATFORM.test(platform) && <DevicePlatformIcon platform={platform} size={14} />}
      <span dir="auto">{label}</span>
    </span>
  )
  return <span className="sidebar-remote-control" data-sidebar="menu-action">
    {mark}
    {host.kind === 'electron' && <DeviceSwitcher key={accountId} trigger={
      <SidebarMenuAction className="sidebar-remote-action" aria-label={t('settings.devices.switchDevice', { name: label })}>
        <HugeiconsIcon icon={MoreHorizontalIcon} size={16} strokeWidth={1.6} className="sidebar-remote-more" />
      </SidebarMenuAction>
    } />}
  </span>
}

// 侧栏宽度由壳层保存：右缘手柄拖完把像素宽度交给 onResize，壳层写偏好并通过 --sidebar-width 应用回来
export function AppSidebar({ onResize, devicePlatform = host.platform, preview }: { onResize?: (width: number) => void; devicePlatform?: string; preview?: ReturnType<typeof useSidebarPreview> } = {}) {
  const { open, isMobile } = useSidebar()
  const { previewOpen, pointerHandlers } = preview ?? {}
  const compact = !open && !isMobile && !previewOpen
  const { t, i18n } = useTranslation()
  const sidebarSide = i18n.dir() === 'rtl' ? 'right' : 'left'
  const target = windowTarget()
  const deviceLabel = target?.transport === 'relay' ? target.name.trim() || target.machineId : t('nav.thisMachine')
  const navigate = useNavigate()
  const newSession = useNewSession()
  const newSessionKeys = shortcutKeys(useHotkeyBinding('newSession')).join(isMac ? '' : '+')
  const { show: openSettings } = useSettingsDialog()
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
  const [renaming, setRenaming] = useState<SessionSummary | null>(null)
  const [deleting, setDeleting] = useState<SessionSummary | null>(null)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const scrollbarTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(scrollbarTimer.current), [])
  // 置顶组、归档组里的项目文件夹默认折叠；展开状态按“组:项目”记在内存里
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
  // 右键与三个点菜单互斥；关闭时机交给共享菜单，悬停不改动菜单状态。
  const [floatingMenu, setFloatingMenu] = useState<{ kind: 'session' | 'project' | 'sort' | 'projects'; id: string } | null>(null)
  const toggleFloating = (kind: 'session' | 'project' | 'sort' | 'projects', id: string) => (open: boolean) => {
    if (open) setRowMenuOpen(false)
    setFloatingMenu(current => open ? { kind, id } : current?.kind === kind && current.id === id ? null : current)
  }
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
    setFloatingMenu(null)
    const session = row.dataset.contextSession
    setRowMenu({ kind: session ? 'session' : 'project', id: session ?? row.dataset.contextProject!, x: event.clientX, y: event.clientY })
    setRowMenuOpen(true)
    if ((event.nativeEvent as PointerEvent).pointerType === 'touch') swallowClick.current = true
  }

  const hasScheduleHistory = ready && supportsSchedules()
  const showSchedules = hasScheduleHistory || (ready && clientSessionReads.remindersAvailable())
  const { groups, tasks: projectTasks, archivedTree } = useSidebarSessionGroups(sessions, projects, hasScheduleHistory)
  const currentSession = useMemo(() => pathname.startsWith('/sessions/') ? sessions.find(session => pathname === `/sessions/${session.id}`) : undefined, [pathname, sessions])
  const activeId = currentSession?.id
  const navigationReveal = useMemo(() => activeId ? { id: activeId, handled: false } : undefined, [activeId])
  const projectRows = useMemo(() => projects.map((project) => {
    const active = pathname === `/projects/${project.id}` || currentSession?.projectId === project.id
    // 记录过的展开状态按账号保存在项目里；没记录过的项目只在包含当前页面时展开
    const expanded = project.expanded ?? active
    return { project, active, expanded, tasks: projectTasks.get(project.id)! }
  }), [projects, projectTasks, pathname, currentSession])
  const byId = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions])
  const folderOpen = (key: string) => expandedFolders.has(key)
  const toggleFolder = (key: string) =>
    setExpandedFolders((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  // 折叠的项目和归档文件夹把其下执行状态、待处理请求和未读结果汇总到行尾；展开着的交给各自的会话行
  const projectBadges = useBadgeRollups(projectRows.map((row) => (row.expanded ? [] : row.tasks)))
  const folderBadges = useBadgeRollups(archivedTree.folders.map((folder) => (folderOpen(`archived:${folder.project.id}`) ? [] : folder.items)))
  /** 当前实际显示的会话顺序：置顶、项目下展开的任务、时间分组、展开的归档；Shift 选段按它算 */
  const visibleOrder = useMemo(() => {
    const archived = [
      ...archivedTree.folders.flatMap((folder) => (folderOpen(`archived:${folder.project.id}`) ? folder.items.map((s) => s.id) : [])),
      ...archivedTree.loose.map((s) => s.id),
    ]
    return [
      ...groups.pinned.map((s) => s.id),
      ...groups.scheduled.map((s) => s.id),
      ...projectRows.flatMap((row) => (row.expanded ? row.tasks.map((s) => s.id) : [])),
      ...groups.time.flatMap((group) => group.items.map((s) => s.id)),
      ...(archivedOpen ? archived : []),
    ]
  }, [groups, projectRows, archivedOpen, archivedTree, expandedFolders])
  const selectableVisible = useMemo(() => visibleOrder.filter((id) => selectable(byId.get(id)!)), [visibleOrder, byId])

  const clearSelection = () => {
    setSelected(EMPTY_SELECTION)
    setLastPicked(null)
  }
  // 分组折叠、会话开始运行或被删掉后，看不见或不能删的项不再算选中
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
  const multipleDeletions = confirmingMany && selectedSessions.length > 1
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

  const sessionMenu = (session: SessionSummary, open: boolean) => (
    <SidebarSessionMenu key={session.id} session={session} open={open} selected={selected.has(session.id)}
      onRename={() => setRenaming(session)} onSelect={() => toggle(session, false)} onDelete={() => setDeleting(session)} />
  )

  const renderSession = (session: SessionSummary, listPosition: number, listSize: number) => (
    <SessionSidebarItem
      key={session.id}
      session={session}
      listPosition={listPosition}
      listSize={listSize}
      pathname={pathname}
      selected={selected.has(session.id)}
      selecting={selected.size > 0}
      menuOpen={menuOpenFor('session', session.id)}
      actionOpen={floatingMenu?.kind === 'session' && floatingMenu.id === session.id}
      onActionOpenChange={toggleFloating('session', session.id)}
      menu={sessionMenu(session, floatingMenu?.kind === 'session' && floatingMenu.id === session.id)}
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
            <SidebarMenuButton aria-label={[project.name, badge?.summary].filter(Boolean).join(' · ')} aria-expanded={open} title={[project.cwd, badge?.summary].filter(Boolean).join('\n')} className="sidebar-folder-toggle" onClick={() => toggleFolder(key)}>
              <HugeiconsIcon icon={open ? Folder02Icon : Folder01Icon} size={15} strokeWidth={1.5} />
              <SidebarTitle>{project.name}</SidebarTitle>
              {badge && <SidebarReminder status={badge.status} count={badge.count} />}
            </SidebarMenuButton>
            {items.length > 0 && <SidebarListCollapse open={open} count={items.length}>{() => <SidebarSessionList sessions={items} renderSession={renderSession} navigationReveal={navigationReveal} className="sidebar-folder-tasks w-auto" />}</SidebarListCollapse>}
          </SidebarMenuItem>
        )
      })}
      {loose.length > 0 && <li className="sidebar-loose-sessions"><SidebarSessionList sessions={loose} renderSession={renderSession} navigationReveal={navigationReveal} /></li>}
    </SidebarMenu>
  )

  const groupLabel: Record<TimeGroupKey, string> = {
    today: t('nav.today'),
    yesterday: t('nav.yesterday'),
    week: t('nav.week'),
    older: t('nav.older'),
  }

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
  const composerPage = pathname === '/' || /^\/projects\/[^/]+\/?$/.test(pathname)
  const schedulesPage = pathname.startsWith('/schedules')

  return (
    <>
    <Sidebar side={sidebarSide} collapsible="icon" className="app-sidebar" previewOpen={previewOpen} {...pointerHandlers}
      drawerTitle={t('nav.sidebarTitle')} drawerDescription={t('nav.sidebarDescription')}
      rail={<SidebarRail onResize={onResize} minWidth={SIDEBAR_WIDTH_MIN} maxWidth={SIDEBAR_WIDTH_MAX} aria-label={t('nav.sidebarRail')} />}>
      <SidebarBrand compact={compact}>{!compact && <SidebarSearchButton />}</SidebarBrand>

      <nav className="sidebar-compact-nav" aria-label={t('nav.home')}>
        {compact && <SidebarSearchButton compact />}
        <IconButtonTip label={[t('nav.newSession'), newSessionKeys].filter(Boolean).join(' · ')}>
          <button type="button" aria-label={t('nav.newSession')} aria-current={composerPage ? 'page' : undefined} onClick={newSession}>
            <HugeiconsIcon icon={MessageAdd02Icon} size={17} strokeWidth={1.65} />
          </button>
        </IconButtonTip>
        <IconButtonTip label={t('nav.remoteConnection')}>
          <button type="button" aria-label={t('nav.remoteConnection')} aria-haspopup="dialog" onClick={() => openSettings('devices')}>
            <HugeiconsIcon icon={ComputerIcon} size={17} strokeWidth={1.65} />
          </button>
        </IconButtonTip>
        <IconButtonTip label={t('settings.sections.knowledgeBases')}>
          <button type="button" aria-label={t('settings.sections.knowledgeBases')} aria-haspopup="dialog" onClick={() => openSettings('knowledgeBases')}>
            <HugeiconsIcon icon={LibraryIcon} size={17} strokeWidth={1.65} />
          </button>
        </IconButtonTip>
        {showSchedules && <IconButtonTip label={t('schedule.title')}>
          <button type="button" aria-label={t('schedule.title')} aria-current={schedulesPage ? 'page' : undefined} onClick={() => navigate('/schedules')}>
            <HugeiconsIcon icon={Clock01Icon} size={17} strokeWidth={1.65} />
          </button>
        </IconButtonTip>}
      </nav>

      {/* 快捷入口固定在列表上方，不跟着会话列表滚走 */}
      <SidebarGroup className="sidebar-section sidebar-navigation">
        <SidebarGroupContent>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton className="sidebar-compose" onClick={newSession}>
                <HugeiconsIcon icon={MessageAdd02Icon} size={16} strokeWidth={1.6} />
                <span>{t('nav.newSession')}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton className="sidebar-compose sidebar-remote" aria-haspopup="dialog" onClick={() => openSettings('devices')}>
                <HugeiconsIcon icon={ComputerIcon} size={16} strokeWidth={1.6} />
                <span className="sidebar-remote-label">{t('nav.remoteConnection')}</span>
              </SidebarMenuButton>
              <RemoteDeviceMark platform={devicePlatform} label={deviceLabel} />
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton className="sidebar-compose" aria-haspopup="dialog" onClick={() => openSettings('knowledgeBases')}>
                <HugeiconsIcon icon={LibraryIcon} size={16} strokeWidth={1.6} />
                <span>{t('settings.sections.knowledgeBases')}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            {showSchedules && <SidebarMenuItem>
              <SidebarMenuButton className="sidebar-compose" isActive={schedulesPage} aria-current={schedulesPage ? 'page' : undefined} onClick={() => navigate('/schedules')}>
                <HugeiconsIcon icon={Clock01Icon} size={16} strokeWidth={1.6} />
                <span>{t('schedule.title')}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>}
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>

      <SidebarContent
        className="sidebar-content"
        onScroll={(event) => {
          const list = event.currentTarget
          list.dataset.scrolling = 'true'
          window.clearTimeout(scrollbarTimer.current)
          scrollbarTimer.current = window.setTimeout(() => {
            delete list.dataset.scrolling
          }, 600)
        }}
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
              <SidebarSessionList sessions={groups.pinned} renderSession={renderSession} navigationReveal={navigationReveal} />
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        {(hasScheduleHistory || groups.scheduled.length > 0) && <SidebarGroup className={cn('sidebar-section sidebar-scheduled-section', groups.scheduled.length > 0 && 'mb-2')}>
          <SidebarGroupLabel>{t('schedule.title')}</SidebarGroupLabel>
          <SidebarGroupContent>
            {groups.scheduled.length ? <SidebarSessionList sessions={groups.scheduled} renderSession={renderSession} navigationReveal={navigationReveal} />
              : <p className="px-2 py-1 text-xs text-muted-foreground">{t('schedule.noChatsYet')}</p>}
          </SidebarGroupContent>
        </SidebarGroup>}

        <SidebarGroup className="sidebar-section sidebar-project-section">
          <SidebarGroupLabel className="flex items-center justify-between">
            {t('projects.title')}
            <DropdownMenu open={floatingMenu?.kind === 'projects'} onOpenChange={toggleFloating('projects', 'header')}>
              <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="sidebar-projects-action text-muted-foreground" aria-label={t('projects.options')} title={t('projects.options')} />}>
                <HugeiconsIcon icon={MoreHorizontalIcon} size={15} strokeWidth={1.6} />
              </DropdownMenuTrigger>
              <DropdownMenuContent side={sidebarSide === 'right' ? 'left' : 'right'} align="start" className="sidebar-popup sidebar-projects-menu">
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
                className="sidebar-add-project w-full justify-start overflow-hidden whitespace-nowrap text-ellipsis text-left text-muted-foreground"
                onClick={() => setCreatingProject(true)}
              >
                {t('projects.empty')}
              </Button>
            )}
            <SidebarMenu className="sidebar-projects" {...projectReorder.listProps}>
              {projectRows.map(({ project, active, expanded, tasks }, position) => (
                  <SidebarMenuItem
                    key={project.id}
                    className="sidebar-project"
                    {...projectReorder.itemProps(project.id)}
                  >
                    <ListDropIndicator placement={projectReorder.placement(project.id)} />
                    <SidebarMenuButton
                      title={[project.missing ? t('projects.missingHint', { cwd: project.cwd }) : project.cwd, projectBadges[position]?.summary].filter(Boolean).join('\n')}
                      aria-label={[project.name, projectBadges[position]?.summary].filter(Boolean).join(' · ')}
                      aria-expanded={expanded}
                      data-context-project={project.id}
                      data-menu-open={menuOpenFor('project', project.id) || undefined}
                      {...projectReorder.handleProps(project.id)}
                      onClick={() => void setExpanded(project.id, !expanded).catch((err: unknown) => notifyError(err))}
                      className={cn('sidebar-project-toggle', active && 'font-medium', project.missing && 'is-missing')}
                    >
                      {/* 文件夹是在应用之外消失的，侧栏照常可点就只会让人一路点到发消息才失败 */}
                      <HugeiconsIcon icon={project.missing ? Alert02Icon : expanded ? Folder02Icon : Folder01Icon} size={15} strokeWidth={1.5} />
                      <SidebarTitle className={project.missing ? 'text-muted-foreground' : undefined}>{project.name}</SidebarTitle>
                      {projectBadges[position] && <SidebarReminder status={projectBadges[position].status} count={projectBadges[position].count} />}
                    </SidebarMenuButton>
                    <ProjectSortMenu project={project} open={floatingMenu?.kind === 'sort' && floatingMenu.id === project.id} onOpenChange={toggleFloating('sort', project.id)} onChange={(sort) => void setSort(project.id, sort).catch((err: unknown) => notifyError(err, t('projects.sort.failed')))} />
                    <DropdownMenu open={floatingMenu?.kind === 'project' && floatingMenu.id === project.id} onOpenChange={toggleFloating('project', project.id)}>
                      <DropdownMenuTrigger render={<SidebarMenuAction showOnHover className="sidebar-project-action" aria-label={t('projects.optionsFor', { name: project.name })} title={t('projects.options')} />}>
                        <HugeiconsIcon icon={MoreHorizontalIcon} size={16} />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent side={sidebarSide === 'right' ? 'left' : 'right'} align="start" className="sidebar-popup">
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
                    {tasks.length > 0 && <SidebarListCollapse open={expanded} count={tasks.length}>{() => <SidebarSessionList sessions={tasks} renderSession={renderSession} navigationReveal={navigationReveal} className="sidebar-project-tasks w-auto" position={position} />}</SidebarListCollapse>}
                  </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {sessions.length === 0 && projects.length === 0 && <p className="sidebar-empty px-4 py-2 text-xs text-muted-foreground">{t('nav.noSessions', { action: t('nav.newSession') })}</p>}

        {groups.time.map((group) => (
          <SidebarGroup key={group.key} className="sidebar-section">
            <SidebarGroupLabel>{groupLabel[group.key]}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarSessionList sessions={group.items} renderSession={renderSession} navigationReveal={navigationReveal} />
            </SidebarGroupContent>
          </SidebarGroup>
        ))}

        {groups.archived.length > 0 && (
          <SidebarGroup className="sidebar-section sidebar-archived">
            <SidebarGroupLabel render={<button type="button" className="sidebar-archived-toggle" aria-expanded={archivedOpen} title={t('nav.archivedHint')} onClick={() => setArchivedOpen((open) => !open)} />}>
              {/* 网站新版归档箱与当前图标库的同名抽屉图标不同。 */}
              <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect className="sidebar-archive-lid" x={3} y={3} width={18} height={5} rx={1.5} />
                <path d="M4.5 8L5.7 18.8C5.84 20.05 6.89 21 8.15 21H15.85C17.11 21 18.16 20.05 18.3 18.8L19.5 8" />
                <path d="M10 12H14" />
              </svg>
              <span>{t('nav.archived')}</span>
            </SidebarGroupLabel>
            <SidebarListCollapse open={archivedOpen} count={groups.archived.length}>{() => <SidebarGroupContent>{renderArchived(archivedTree)}</SidebarGroupContent>}</SidebarListCollapse>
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
        <SidebarUserMenu compact={compact} />
      </SidebarFooter>
      <DropdownMenu open={rowMenuOpen && Boolean(menuSession || menuProject)} onOpenChange={(open) => setRowMenuOpen(open)}>
        <DropdownMenuContent anchor={rowMenu ? pointAnchor(rowMenu.x, rowMenu.y) : undefined} side="bottom" align="start" sideOffset={2} className="sidebar-popup">
          {menuSession ? sessionMenu(menuSession, rowMenuOpen) : menuProject ? projectMenu(menuProject) : null}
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
            <AlertDialogTitle>{multipleDeletions ? t('nav.deleteManyTitle', { count: selectedSessions.length }) : t('nav.deleteTitle')}</AlertDialogTitle>
            {/* 有普通对话时文案不再说“文件不受影响”，由下面的勾选决定工作区去留；只有项目和文件夹会话时照旧说明目录不动 */}
            <AlertDialogDescription>
              <span className="block break-words">{t('settings.devices.executionDevice')} · <bdi>{deviceLabel}</bdi></span>
              {t(multipleDeletions ? (deleteHasWorkspace ? 'nav.deleteManyWorkspaceDesc' : 'nav.deleteManyDesc') : deleteHasWorkspace ? 'nav.deleteWorkspaceDesc' : 'nav.deleteDesc')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteHasWorkspace && (
            <label className="flex cursor-pointer items-center gap-2 text-sm select-none">
              <Checkbox checked={deleteWorkspace} onCheckedChange={(checked) => setDeleteWorkspace(checked === true)} />
              {t(multipleDeletions ? 'nav.deleteManyWorkspaceOption' : 'nav.deleteWorkspaceOption')}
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
    </>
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
