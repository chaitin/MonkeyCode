import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react"
import { RefreshCw } from "lucide-react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Alert02Icon,
  Archive02Icon,
  ArchiveRestoreIcon,
  Cancel01Icon,
  CheckmarkSquare02Icon,
  Delete02Icon,
  Edit02Icon,
  Folder01Icon,
  Folder02Icon,
  FolderOpenIcon,
  FolderAddIcon,
  MoreHorizontalIcon,
  MessageAdd02Icon,
  NoteEditIcon,
  PinIcon,
  PinOffIcon,
  SidebarLeftIcon,
} from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { WorkspaceSettings } from "./workspace-settings"
import { WorkspaceIdentity } from "./workspace-identity"
import { BrandLogo } from "@/components/brand-logo"
import { useBranding } from "@/hooks/use-branding"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { Project, Session } from "@/lib/device-workspace"
import type {
  SidebarAction,
  SidebarActionResult,
} from "@/lib/device-sidebar-actions"
import {
  SidebarDialog,
  type SidebarPrompt,
  type ReadFolder,
} from "./device-sidebar-dialog"
import { SidebarSearch } from "./device-sidebar-search"
import { DeviceSessionTitle } from "./device-session-title"
import { DeviceSessionAvatar } from "./device-session-avatar"
import { timeGroup, timestamp } from "./device-sidebar-groups"
import "./device-sidebar-list.css"

type IconType = ComponentProps<typeof HugeiconsIcon>["icon"]
function Entry({
  icon,
  label,
  onClick,
  disabled,
  danger,
}: {
  icon: IconType
  label: string
  onClick: () => void
  disabled?: boolean
  danger?: boolean
}) {
  return (
    <DropdownMenuItem
      disabled={disabled}
      variant={danger ? "destructive" : "default"}
      onClick={onClick}
    >
      <HugeiconsIcon icon={icon} size={16} aria-hidden="true" />
      {label}
    </DropdownMenuItem>
  )
}

export function DeviceNavigation({
  remoteConnection,
  onNewSession,
  onCreateProject,
  compact,
  onToggle,
  projects,
  sessions,
  completed,
  session,
  project,
  loaded,
  connected,
  writable,
  canBrowseFolders,
  menuBusy,
  onAction,
  onReadFolder,
  onMenuError,
  busy,
  error,
  notice,
  onSelect,
  onRefresh,
}: {
  remoteConnection: ReactNode
  onNewSession: (project?: string) => void
  onCreateProject: () => void
  compact: boolean
  onToggle: () => void
  projects: Project[]
  sessions: Session[]
  completed?: ReadonlySet<string>
  session: string
  project: string
  loaded: boolean
  connected: boolean
  writable: boolean
  canBrowseFolders: boolean
  menuBusy: boolean
  onAction: (op: SidebarAction) => Promise<SidebarActionResult>
  onReadFolder: ReadFolder
  onMenuError: (message: string) => void
  busy: boolean
  error: string
  notice: string
  onSelect: (id: string, project?: string) => void
  onRefresh: () => void
}) {
  const { branding, workspaceLabel } = useBranding()
  const toggleRef = useRef<HTMLButtonElement>(null)
  const refocus = useRef(false)
  useEffect(() => {
    if (refocus.current) toggleRef.current?.focus({ preventScroll: true })
    refocus.current = false
  }, [compact])
  const toggleLabel = compact ? "展开侧栏" : "收起侧栏"
  const foldButton = (
    <Button
      key="toggle"
      ref={toggleRef}
      variant="ghost"
      size="icon-sm"
      type="button"
      aria-label={toggleLabel}
      aria-expanded={!compact}
      title={toggleLabel}
      onClick={() => {
        refocus.current = true
        onToggle()
      }}
    >
      {compact ? (
        <BrandLogo alt="" draggable={false} className="dw-header-logo" />
      ) : (
        <HugeiconsIcon
          icon={SidebarLeftIcon}
          size={16}
          strokeWidth={2}
          aria-hidden="true"
        />
      )}
    </Button>
  )
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const [projectMenu, setProjectMenu] = useState<{ id: string; point?: DOMRect } | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const [dialog, setDialog] = useState<{
    target: SidebarPrompt
    returnTo: HTMLElement | null
  } | null>(null)
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const lastPick = useRef("")
  const selected = sessions.filter(
    (s) => picked.has(s.id) && s.status !== "running"
  )
  const blocked = !writable || menuBusy || busy
  const prompt = (target: SidebarPrompt) =>
    setDialog({ target, returnTo: opener.current })
  const confirmDelete = (items: Session[]) => {
    if (items.length)
      prompt({
        kind: "delete",
        ids: items.map((s) => s.id),
        name: items[0].title,
        operationId: crypto.randomUUID(),
      })
  }
  function visibleIds() {
    return Array.from(
      scroll.current?.querySelectorAll<HTMLElement>("[data-pick-id]") ?? [],
      (e) => e.dataset.pickId!
    )
  }
  function pick(s: Session, range = false) {
    if (s.status === "running") return
    const visible = visibleIds(),
      a = visible.indexOf(lastPick.current),
      b = visible.indexOf(s.id)
    const ids =
      range && a >= 0 && b >= 0
        ? visible.slice(Math.min(a, b), Math.max(a, b) + 1)
        : [s.id]
    lastPick.current = s.id
    setPicked((prev) => {
      const next = new Set(prev)
      for (const id of ids) {
        if (prev.has(s.id)) next.delete(id)
        else next.add(id)
      }
      return next
    })
  }
  async function flag(
    items: Session[],
    field: "pinned" | "archived",
    value: boolean,
    clear = false
  ) {
    try {
      const result = await onAction({
        kind: "flag",
        ids: items.map((s) => s.id),
        field,
        value,
      })
      if (clear)
        setPicked((prev) => {
          const next = new Set(prev)
          for (const id of result.succeeded) next.delete(id)
          return next
        })
    } catch (e) {
      onMenuError(e instanceof Error ? e.message : "设备操作失败。")
    }
  }
  function note() {
    return (
      !canBrowseFolders && (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          {!connected
            ? "设备未连接"
            : !writable
              ? "当前设备连接为只读"
              : "当前连接不支持浏览设备目录"}
        </p>
      )
    )
  }
  const sorted = useMemo(
    () =>
      [...sessions].sort(
        (a, b) => timestamp(b.updatedAt) - timestamp(a.updatedAt)
      ),
    [sessions]
  )
  const current = sorted.find((s) => s.id === session)
  const context = projects.find(
    (p) => p.id === (session ? current?.projectId : project)
  )
  const archived = sorted
    .filter((s) => s.archivedAt)
    .sort((a, b) => timestamp(b.archivedAt) - timestamp(a.archivedAt))
  const pinned = sorted.filter((s) => s.pinned && !s.archivedAt)
  const regular = sorted.filter((s) => !s.pinned && !s.archivedAt)
  const ids = new Set(projects.map((p) => p.id))
  const loose = regular.filter((s) => !ids.has(s.projectId))
  const archiveOpen = opened.archive ?? !!current?.archivedAt
  function toggle(key: string, value: boolean) {
    setOpened((prev) => ({ ...prev, [key]: !value }))
  }
  function select(id: string, p?: string) {
    const target = sorted.find((s) => s.id === id)
    if (target || p)
      setOpened((prev) => ({
        ...prev,
        ...(target?.archivedAt ? { archive: true } : {}),
        [(target?.archivedAt ? "a:" : "p:") + (target?.projectId || p || "")]:
          true,
      }))
    if (!id && p) onNewSession(p)
    else onSelect(id, p)
  }
  useEffect(() => {
    const el = scroll.current?.querySelector<HTMLElement>(
      '[aria-current="page"]'
    )
    if (el) el.scrollIntoView({ block: "nearest" })
  }, [session, current?.id, current?.pinned, current?.archivedAt, loaded])
  function row(s: Session) {
    const running = s.status === "running",
      done = completed?.has(s.id)
    const target = {
      id: s.id,
      name: s.title,
      cwd: s.cwd,
      userTitle: s.userTitle,
    }
    return (
      <div
        className="dw-project-row dw-session-row"
        key={s.id}
        data-picked={(picked.has(s.id) && !running) || undefined}
      >
        <button
          type="button"
          className="dw-row"
          aria-current={s.id === session ? "page" : undefined}
          aria-label={done ? s.title + " · 已完成" : undefined}
          data-pick-id={running ? undefined : s.id}
          aria-pressed={selected.length ? picked.has(s.id) : undefined}
          disabled={busy}
          onClick={(e) => {
            if (
              (selected.length || e.ctrlKey || e.metaKey || e.shiftKey) &&
              !running
            )
              pick(s, e.shiftKey)
            else select(s.id)
          }}
        >
          <DeviceSessionAvatar expertId={s.expertId} />
          <DeviceSessionTitle title={s.title} />
          {done && (
            <span className="dw-completed-chip" aria-hidden="true">
              已完成
            </span>
          )}
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={s.title + "的会话操作"}
            onFocus={(e) => {
              opener.current = e.currentTarget
            }}
            className="dw-item-action"
          >
            <HugeiconsIcon
              icon={MoreHorizontalIcon}
              size={16}
              aria-hidden="true"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            fadeOnly
            className="dw-sidebar-popup"
            side="right"
            align="start"
          >
            {note()}
            <Entry
              icon={Edit02Icon}
              label="重命名"
              disabled={blocked}
              onClick={() => prompt({ ...target, kind: "renameSession" })}
            />
            <Entry
              icon={FolderOpenIcon}
              label="打开工作区目录"
              disabled={blocked || !canBrowseFolders || !s.cwd}
              onClick={() => prompt({ ...target, kind: "browse" })}
            />
            <DropdownMenuSeparator />
            {!s.archivedAt && (
              <Entry
                icon={s.pinned ? PinOffIcon : PinIcon}
                label={s.pinned ? "取消置顶" : "置顶"}
                disabled={blocked}
                onClick={() => void flag([s], "pinned", !s.pinned)}
              />
            )}
            <Entry
              icon={s.archivedAt ? ArchiveRestoreIcon : Archive02Icon}
              label={s.archivedAt ? "取消归档" : "归档"}
              disabled={blocked}
              onClick={() => void flag([s], "archived", !s.archivedAt)}
            />
            <Entry
              icon={CheckmarkSquare02Icon}
              label={picked.has(s.id) ? "取消选中" : "选择多个…"}
              disabled={busy || menuBusy || running}
              onClick={() => pick(s)}
            />
            <DropdownMenuSeparator />
            <Entry
              icon={Delete02Icon}
              label="删除"
              danger
              disabled={blocked || running}
              onClick={() => confirmDelete([s])}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    )
  }
  function folder(p: Project, items: Session[], archive = false) {
    const target = { id: p.id, name: p.name, cwd: p.cwd }
    const key = (archive ? "a:" : "p:") + p.id
    const active =
      context?.id === p.id &&
      (archive ? !!current?.archivedAt : !current?.archivedAt)
    const expanded = opened[key] ?? active
    const missing = !archive && p.missing
    return (
      <div key={key} className="dw-sidebar-folder">
        <div className="dw-project-row">
          <button
            type="button"
            className="dw-row"
            aria-expanded={expanded}
            aria-label={p.name}
            title={p.missing ? "项目目录不可用：" + p.cwd : p.cwd}
            onContextMenu={archive ? undefined : (event) => {
              event.preventDefault()
              opener.current = event.currentTarget
              setProjectMenu({ id: p.id, point: new DOMRect(event.clientX, event.clientY, 0, 0) })
            }}
            onClick={() => toggle(key, expanded)}
          >
            <HugeiconsIcon
              icon={
                missing ? Alert02Icon : expanded ? Folder02Icon : Folder01Icon
              }
              size={15}
              strokeWidth={1.5}
              aria-hidden="true"
              className={missing ? "dw-missing-folder" : undefined}
            />
            <span>{p.name}</span>
          </button>
          {!archive && (
            <DropdownMenu
              open={projectMenu?.id === p.id}
              onOpenChange={(open) => setProjectMenu((previous) =>
                open ? { id: p.id } : previous?.id === p.id ? null : previous
              )}
            >
              <DropdownMenuTrigger
                aria-label={p.name + "的项目操作"}
                onFocus={(e) => {
                  opener.current = e.currentTarget
                }}
                className="dw-item-action"
              >
                <HugeiconsIcon
                  icon={MoreHorizontalIcon}
                  size={16}
                  aria-hidden="true"
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                fadeOnly
                className="dw-sidebar-popup"
                side="right"
                align="start"
                anchor={projectMenu?.id === p.id && projectMenu.point
                  ? { getBoundingClientRect: () => projectMenu.point! }
                  : undefined}
              >
                {note()}
                <Entry
                  icon={NoteEditIcon}
                  label="新建任务"
                  disabled={busy}
                  onClick={() => select("", p.id)}
                />
                <Entry
                  icon={FolderOpenIcon}
                  label="打开工作区目录"
                  disabled={blocked || !canBrowseFolders || p.missing}
                  onClick={() => prompt({ ...target, kind: "browse" })}
                />
                <DropdownMenuSeparator />
                <Entry
                  icon={Edit02Icon}
                  label="重命名"
                  disabled={blocked}
                  onClick={() => prompt({ ...target, kind: "renameProject" })}
                />
                <Entry
                  icon={Folder01Icon}
                  label="重新指定文件夹…"
                  disabled={blocked}
                  onClick={() => prompt({ ...target, kind: "relocate" })}
                />
                <Entry
                  icon={Delete02Icon}
                  label="移除项目"
                  danger
                  disabled={blocked}
                  onClick={() => prompt({ ...target, kind: "removeProject" })}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {expanded && items.length > 0 && (
          <div className="dw-project-children">{items.map(row)}</div>
        )}
      </div>
    )
  }
  return (
    <nav
      aria-label="设备会话导航"
      className="dw-navigation"
      data-compact={compact || undefined}
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          selected.length &&
          !dialog &&
          !e.defaultPrevented &&
          !(e.target as HTMLElement).closest('[role="menu"]')
        ) {
          e.stopPropagation()
          setPicked(new Set())
        }
      }}
    >
      <header className="dw-nav-header">
        {compact ? (
          foldButton
        ) : (
          <>
            <BrandLogo alt="" draggable={false} className="dw-header-logo" />
            <div className="dw-header-brand">
              <strong title={branding.product_name}>
                {branding.product_name}
              </strong>
              {workspaceLabel && (
                <small title={workspaceLabel}>{workspaceLabel}</small>
              )}
            </div>
          </>
        )}
        <SidebarSearch
          projects={projects}
          sessions={sorted}
          busy={busy}
          onSelect={select}
        />
        {!compact && foldButton}
      </header>
      <div className="dw-nav-actions">
        <button
          type="button"
          className="dw-shortcut"
          aria-label="新建会话"
          title="新建会话"
          aria-current={compact && !session ? "page" : undefined}
          disabled={busy}
          onClick={() => onNewSession(context?.id)}
        >
          <HugeiconsIcon
            icon={MessageAdd02Icon}
            size={compact ? 17 : 16}
            strokeWidth={compact ? 1.65 : 1.6}
            aria-hidden="true"
          />
          {!compact && <span>新建会话</span>}
        </button>
        {remoteConnection}
      </div>
      <div ref={scroll} className="dw-nav-scroll dw-sidebar-list">
        {error && (
          <p role="alert" className="dw-nav-error">
            {error}
            <Button size="icon-sm" variant="ghost" aria-label="刷新项目和会话" disabled={!connected} onClick={onRefresh}>
              <RefreshCw />
            </Button>
          </p>
        )}
        {!error && notice && (
          <p role="status" className="dw-empty">
            {notice}
          </p>
        )}
        {!loaded && !error && (
          <p className="dw-empty">
            {connected ? "正在读取项目和会话…" : "连接后显示项目和会话"}
          </p>
        )}
        {loaded && (
          <>
            {!!pinned.length && (
              <section>
                <h3>置顶</h3>
                {pinned.map(row)}
              </section>
            )}
            <section aria-label="项目">
              <h3 className="relative">项目
                <DropdownMenu>
                  <DropdownMenuTrigger className="dw-item-action" aria-label="项目选项" title="项目选项">
                    <HugeiconsIcon icon={MoreHorizontalIcon} size={16} aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="dw-sidebar-popup" side="right" align="start">
                    <Entry icon={FolderAddIcon} label="创建项目" disabled={blocked} onClick={onCreateProject} />
                  </DropdownMenuContent>
                </DropdownMenu>
              </h3>
              {projects.map((p) =>
                folder(
                  p,
                  regular.filter((s) => s.projectId === p.id)
                )
              )}
              {!projects.length && <button type="button" className="dw-row" disabled={blocked} onClick={onCreateProject}>创建第一个项目</button>}
            </section>
            {Array.from(new Set(loose.map((s) => timeGroup(s)))).map(
              (group) => (
                <section key={group}>
                  <h3>{group}</h3>
                  {loose.filter((s) => timeGroup(s) === group).map(row)}
                </section>
              )
            )}
            {!!archived.length && (
              <section>
                <button
                  type="button"
                  className="dw-row dw-archive-toggle"
                  aria-expanded={archiveOpen}
                  onClick={() => toggle("archive", archiveOpen)}
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect
                      className="dw-archive-lid"
                      x="3"
                      y="3"
                      width="18"
                      height="5"
                      rx="1.5"
                    />
                    <path d="M4.5 8L5.7 18.8C5.84 20.05 6.89 21 8.15 21H15.85C17.11 21 18.16 20.05 18.3 18.8L19.5 8M10 12h4" />
                  </svg>
                  <span>归档</span>
                </button>
                {archiveOpen && (
                  <>
                    {projects
                      .filter((p) => archived.some((s) => s.projectId === p.id))
                      .map((p) =>
                        folder(
                          p,
                          archived.filter((s) => s.projectId === p.id),
                          true
                        )
                      )}
                    {archived.filter((s) => !ids.has(s.projectId)).map(row)}
                  </>
                )}
              </section>
            )}
            {!sessions.length && <p className="dw-empty">暂无会话</p>}
          </>
        )}
      </div>
      {!!selected.length && (
        <div
          role="toolbar"
          aria-label="已选中的会话"
          className="dw-selection-tools"
        >
          <span aria-live="polite">已选 {selected.length} 个</span>
          {(
            [
              [
                "全选或取消全选",
                CheckmarkSquare02Icon,
                () => {
                  const ids = visibleIds()
                  setPicked(
                    ids.every((id) => picked.has(id)) ? new Set() : new Set(ids)
                  )
                },
                menuBusy,
              ],
              [
                selected.every((s) => s.pinned && !s.archivedAt)
                  ? "取消置顶"
                  : "置顶",
                selected.every((s) => s.pinned && !s.archivedAt)
                  ? PinOffIcon
                  : PinIcon,
                () =>
                  void flag(
                    selected.filter((s) => !s.archivedAt),
                    "pinned",
                    !selected.every((s) => s.pinned && !s.archivedAt),
                    true
                  ),
                blocked || selected.every((s) => s.archivedAt),
              ],
              [
                selected.every((s) => s.archivedAt) ? "取消归档" : "归档",
                selected.every((s) => s.archivedAt)
                  ? ArchiveRestoreIcon
                  : Archive02Icon,
                () =>
                  void flag(
                    selected,
                    "archived",
                    !selected.every((s) => s.archivedAt),
                    true
                  ),
                blocked,
              ],
              ["删除", Delete02Icon, () => confirmDelete(selected), blocked],
              ["取消", Cancel01Icon, () => setPicked(new Set()), menuBusy],
            ] as const
          ).map(([label, icon, run, disabled]) => (
            <Button
              key={label}
              size="icon-xs"
              variant="ghost"
              type="button"
              aria-label={label}
              title={label}
              disabled={disabled}
              onClick={(e) => {
                opener.current = e.currentTarget
                run()
              }}
            >
              <HugeiconsIcon icon={icon} size={15} />
            </Button>
          ))}
        </div>
      )}
      {dialog && writable && (
        <SidebarDialog
          target={dialog.target}
          returnTo={dialog.returnTo}
          read={onReadFolder}
          canBrowseFolders={canBrowseFolders}
          act={onAction}
          close={() => setDialog(null)}
        />
      )}
      <div className="dw-nav-footer">
        <WorkspaceIdentity sidebar />
        <WorkspaceSettings iconOnly />
      </div>
    </nav>
  )
}
