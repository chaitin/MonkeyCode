import { useRef, useState } from "react"
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip"
import { Button } from "@/components/ui/button"
import assistantAvatar from "@/assets/composer-assistant.png"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowDown01Icon,
  FlashIcon,
  ShieldPlusIcon,
} from "@hugeicons/core-free-icons"
import { ChevronDown, Folder, Plus, Sparkles } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { DeviceChannel } from "@/lib/device-connection"
import { ComposerActionsMenu } from "./composer-actions-menu"
import type { ComposerChoice } from "@/lib/device-composer-options"
import type { Project } from "@/lib/device-workspace"

const row = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)
const modes: Record<string, string> = {
  auto: "按需确认",
  bypassPermissions: "完全信任",
  default: "逐项确认",
  plan: "仅规划",
}
const modeIcon = (id?: string) =>
  id === "bypassPermissions" ? FlashIcon : ShieldPlusIcon
const help: Record<string, string> = {
  default: "执行操作前向你请求确认。",
  plan: "先分析任务并制定计划。",
  auto: "常规操作自动执行，受保护的操作会先征求你的确认。",
  bypassPermissions: "文件修改和命令自动执行，跳过常规授权确认。",
}
export function WorkspaceControl({
  projects,
  project,
  folder,
  loading,
  error,
  disabled,
  onProject,
  onCreate,
  onPickFolder,
}: {
  projects: Project[]
  project: string
  folder: string
  loading: boolean
  error: string
  disabled: boolean
  onProject: (v: string) => void
  onCreate?: () => void
  onPickFolder?: () => void
}) {
  const active = projects.find((p) => p.id === project)
  const label = active?.name || (project ? "项目不可用" : folder.split(/[\\/]/).filter(Boolean).at(-1) || folder || "选择项目")
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        type="button"
        className="dc-chip dc-workspace"
        disabled={disabled}
        aria-label="选择工作区"
        title={active?.cwd || folder || "选择项目"}
      >
        <Folder size={14} />
        <span>{label}</span>
        <ChevronDown size={12} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="bottom"
        sideOffset={7}
        className="dc-menu dc-project-options"
      >
        <DropdownMenuRadioGroup value={project || (folder ? "" : "__no_project__")} onValueChange={(id) => onProject(id === "__no_project__" ? "" : id)}>
          <DropdownMenuRadioItem value="__no_project__" closeOnClick>
            不关联项目
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>项目</DropdownMenuLabel>
            {projects.map((p) => (
              <DropdownMenuRadioItem
                key={p.id}
                value={p.id}
                closeOnClick
                title={p.cwd}
              >
                <span className="truncate">
                  {p.name}
                  {p.missing && "（目录不可用）"}
                </span>
              </DropdownMenuRadioItem>
            ))}
            {!projects.length && loading && <DropdownMenuItem disabled>正在读取项目…</DropdownMenuItem>}
            {error && <p role="alert" className="px-2 text-xs text-destructive">{error}</p>}
            <DropdownMenuItem disabled={!onCreate} onClick={onCreate}><Plus size={15} />创建项目</DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!onPickFolder} onClick={onPickFolder}><Folder size={15} />选择其他文件夹…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
export function PermissionControl({
  mode,
  disabled,
  home,
  onChange,
}: {
  mode?: string
  disabled: boolean
  home: boolean
  onChange: (v: string) => void
}) {
  const name = mode ? (modes[mode] ?? mode) : "权限未确认"
  const label = "执行权限：" + name
  const rows =
    mode && !["auto", "bypassPermissions"].includes(mode)
      ? [mode, "auto", "bypassPermissions"]
      : ["auto", "bypassPermissions"]
  if (!home) {
    const next = mode === "auto" ? "bypassPermissions" : "auto"
    const hint = "点击切换为「" + modes[next] + "」"
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="dc-chip dc-mode"
              data-trusted={mode === "bypassPermissions" || undefined}
              disabled={disabled || !mode}
              aria-label={label + " · " + hint}
              onClick={() => {
                if (!disabled && mode) onChange(next)
              }}
            />
          }
        >
          <HugeiconsIcon
            icon={modeIcon(mode)}
            size={16}
            className="composer-permission-icon size-4"
            strokeWidth={1.6}
            aria-hidden="true"
          />
          <span className="dc-mode-label">{name}</span>
        </TooltipTrigger>
        <TooltipContent
          side="top"
          align="center"
          sideOffset={8}
          className="dc-mode-bubble"
        >
          <div>
            <dl>
              {rows.map((id) => (
                <div key={id} data-current={id === mode || undefined}>
                  <dt className="dc-mode-heading">
                    <HugeiconsIcon
                      icon={modeIcon(id)}
                      size={14}
                      className="size-3.5"
                      strokeWidth={1.6}
                      aria-hidden="true"
                    />
                    {modes[id] ?? id}
                    {id === mode && (
                      <span className="dc-current-mode">当前</span>
                    )}
                  </dt>
                  <dd className="dc-mode-description">{help[id]}</dd>
                </div>
              ))}
            </dl>
            <p className="dc-mode-instruction">{hint}</p>
          </div>
        </TooltipContent>
      </Tooltip>
    )
  }
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        disabled={disabled || !mode}
        aria-label={label}
        data-trusted={mode === "bypassPermissions" || undefined}
        render={
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="dc-chip dc-permission"
          />
        }
      >
        <HugeiconsIcon
          icon={modeIcon(mode)}
          size={14}
          className="composer-permission-icon size-3.5"
          strokeWidth={1.6}
          aria-hidden="true"
        />
        <span>{name}</span>
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          size={11}
          className="size-[11px]"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="bottom"
        align="end"
        sideOffset={7}
        className="dc-menu dc-mode-options"
        aria-label="执行权限"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>执行权限</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={mode}
            onValueChange={(v) => {
              if (!disabled && v !== mode) onChange(v)
            }}
          >
            {rows.map((id) => (
              <DropdownMenuRadioItem
                key={id}
                value={id}
                label={modes[id] ?? id}
                disabled={disabled}
                closeOnClick
              >
                <HugeiconsIcon
                  icon={modeIcon(id)}
                  size={15}
                  className="size-[15px]"
                  strokeWidth={1.6}
                  aria-hidden="true"
                />
                <span className="dc-mode-copy">
                  <span>{modes[id] ?? id}</span>
                  <small>{help[id]}</small>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

type Named = { id: string; name: string; description?: string }
async function readExperts(
  ch: DeviceChannel,
  session: string
): Promise<Named[]> {
  const value = await ch.request("_monkeyai/session/resources", {
    sessionId: session,
  })
  if (!row(value) || value.sessionId !== session)
    throw new Error("无法确认当前会话的专家。")
  const items =
    row(value.snapshot) && Array.isArray(value.snapshot.items)
      ? value.snapshot.items.filter(row)
      : []
  const experts = items
    .filter(
      (x) =>
        x.kind === "expert" &&
        x.available === true &&
        typeof x.id === "string" &&
        typeof x.name === "string"
    )
    .map((x) => ({
      id: String(x.id),
      name: String(x.name),
      description:
        typeof x.description === "string" ? x.description : undefined,
    }))
  const expert = value.expert
  if (
    row(expert) &&
    typeof expert.id === "string" &&
    typeof expert.name === "string"
  )
    experts.push({
      id: expert.id,
      name: expert.name,
      description:
        typeof expert.description === "string" ? expert.description : undefined,
    })
  return experts
}
function ExpertPanel({
  items,
  value,
  disabled,
  onSelect,
}: {
  items: Named[]
  value?: string
  disabled: boolean
  onSelect: (id: string) => void
}) {
  const [query, setQuery] = useState("")
  const list = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number>()
  const visible = items.filter((e) =>
    (e.name + " " + (e.description ?? ""))
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase())
  )
  return (
    <>
      <input
        className="dc-expert-search"
        aria-label="搜索专家名称或擅长领域"
        placeholder="搜索专家名称或擅长领域"
        value={query}
        onChange={(e) => {
          if (!query) setHeight(list.current?.clientHeight)
          setQuery(e.target.value)
          if (list.current) list.current.scrollTop = 0
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault()
            list.current
              ?.querySelector<HTMLElement>(
                '[role="menuitemradio"]:not([aria-disabled="true"])'
              )
              ?.focus()
          }
          if (e.key !== "Escape" && e.key !== "Tab") e.stopPropagation()
        }}
      />
      <div
        className="dc-expert-list"
        ref={list}
        style={{ height: query ? height : undefined }}
      >
        {visible.length > 1 && visible[0].id === "" && (
          <p className="dc-expert-label">置顶</p>
        )}
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={onSelect}
          aria-label="专家"
        >
          {visible.map((e) => (
            <DropdownMenuRadioItem
              key={e.id}
              value={e.id}
              label={e.name}
              title={e.description}
              disabled={disabled}
              closeOnClick
            >
              <span className="dc-expert-icon">
                {e.id ? (
                  <Sparkles size={16} />
                ) : (
                  <img src={assistantAvatar} alt="" />
                )}
              </span>
              <span className="dc-expert-copy">
                <span>{e.name}</span>
                <small>{e.description}</small>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {!visible.length && <p className="dc-expert-empty">没有匹配的专家</p>}
      </div>
      <div className="dc-expert-footer">
        <DropdownMenuItem disabled>管理专家</DropdownMenuItem>
      </div>
    </>
  )
}
type Options = {
  session: string
  channel?: DeviceChannel
  choice?: ComposerChoice
  knownExperts: string[]
  disabled: boolean
  configuring: boolean
  running: boolean
  onExpert: (v: string) => void
  showMention: boolean
  pickFiles?: () => void
  fileHint?: string
}
export function ComposerTools({
  session,
  channel,
  choice,
  knownExperts,
  disabled,
  configuring,
  running,
  onExpert,
  showMention,
  pickFiles,
  fileHint,
}: Options) {
  const [result, setResult] = useState<{
    ch: DeviceChannel
    session: string
    data?: Named[]
    error?: string
  }>()
  const seq = useRef(0)
  const current =
    result?.ch === channel && result?.session === session ? result : undefined
  const load = (open: boolean) => {
    if (!open || !channel || !session) return
    const n = ++seq.current
    void readExperts(channel, session).then(
      (data) => {
        if (n === seq.current) setResult({ ch: channel, session, data })
      },
      (e) => {
        if (n === seq.current)
          setResult({
            ch: channel,
            session,
            error: e instanceof Error ? e.message : "设备未返回资源清单。",
          })
      }
    )
  }
  const experts = new Map(
    knownExperts.map((id): [string, Named] => [id, { id, name: id }])
  )
  for (const x of current?.data ?? []) experts.set(x.id, x)
  const id = choice?.expertId
  const roleName = id
    ? (experts.get(id)?.name ?? id)
    : choice
      ? "通用助理"
      : "角色未确认"
  const roles = (
    <ExpertPanel
      items={[
        {
          id: "",
          name: "通用助理",
          description: "解答问题、撰写内容、分析资料和编写代码。",
        },
        ...Array.from(experts.values()).filter(
          (e) => e.id && e.id !== "monkeyai-design"
        ),
      ]}
      value={id}
      disabled={disabled || running || configuring}
      onSelect={onExpert}
    />
  )
  return (
    <div className="dc-tools-left">
      <ComposerActionsMenu
        showMention={showMention}
        pickFiles={pickFiles}
        fileHint={fileHint}
      />
      <DropdownMenu modal={false} onOpenChange={load}>
        <DropdownMenuTrigger
          type="button"
          className="dc-chip dc-role"
          disabled={disabled || running}
          aria-label={"执行角色：" + roleName}
          title={"执行角色：" + roleName}
        >
          <span className="dc-avatar">
            {id ? (
              <Sparkles size={16} />
            ) : (
              <img src={assistantAvatar} alt="" width={20} height={20} />
            )}
          </span>
          <span className="dc-role-name">{roleName}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          side="top"
          sideOffset={8}
          className="dc-menu dc-expert-menu"
        >
          {roles}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
