import { useEffect, useId, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  AiBeautifyIcon,
  Alert02Icon,
  BubbleChatIcon,
  FolderOpenIcon,
  Search01Icon,
} from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import type { Project, Session } from "@/lib/device-workspace"

import { timeGroup } from "./device-sidebar-groups"
import "./device-sidebar-search.css"

function Highlight({ text, query }: { text: string; query: string }) {
  const at = query ? text.toLowerCase().indexOf(query) : -1
  if (at < 0) return text
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </>
  )
}

export function SidebarSearch({
  projects,
  sessions,
  busy,
  onSelect,
}: {
  projects: Project[]
  sessions: Session[]
  busy: boolean
  onSelect: (id: string, project?: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const afterClose = useRef<(() => void) | null>(null)
  function toggle(next: boolean) {
    setOpen(next)
    if (next) {
      afterClose.current = null
      setQuery("")
      setIndex(0)
    }
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "k" &&
        !e.isComposing
      ) {
        e.preventDefault()
        toggle(true)
      }
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [])
  const q = query.trim().toLowerCase()
  const hit = (s: string) => s.toLowerCase().includes(q)
  const found = sessions.filter((s) =>
    q ? hit(s.title) || (!s.isDefaultWorkspace && hit(s.cwd)) : !s.archivedAt
  )
  const projectNames = new Map(projects.map((p) => [p.id, p.name]))
  const options = [
    ...projects
      .filter((p) => q && (hit(p.name) || hit(p.cwd)))
      .map((p) => ({
        key: "p:" + p.id,
        title: p.name,
        icon: p.missing ? Alert02Icon : FolderOpenIcon,
        archived: false,
        path: p.cwd,
        detail: p.cwd,
        group: "项目",
        disabled: p.missing,
        select: () => onSelect("", p.id),
      })),
    ...found.slice(0, 50).map((s) => ({
      key: "s:" + s.id,
      title: s.title,
      icon: s.expertId === "monkeyai-design" ? AiBeautifyIcon : BubbleChatIcon,
      archived: !!s.archivedAt,
      path: s.isDefaultWorkspace ? "" : s.cwd,
      detail:
        projectNames.get(s.projectId) ||
        (q && !hit(s.title)
          ? s.cwd.split(/[\\/]/).filter(Boolean).at(-1)
          : "") ||
        "",
      group: timeGroup(s),
      disabled: false,
      select: () => onSelect(s.id),
    })),
  ]
  const selectable = options.flatMap((o, i) => (o.disabled ? [] : [i]))
  const active = selectable.includes(index)
    ? index
    : (selectable.find((i) => i >= index) ?? selectable.at(-1) ?? -1)
  function choose(i: number) {
    const item = options[i]
    if (!item || busy || item.disabled) return
    // 窄屏选中结果会关闭整个侧栏抽屉，等搜索弹窗淡出后再导航。
    afterClose.current = item.select
    toggle(false)
  }
  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" })
  }, [active, query])
  return (
    <Dialog
      open={open}
      onOpenChange={toggle}
      onOpenChangeComplete={(next) => {
        if (!next) {
          const select = afterClose.current
          afterClose.current = null
          select?.()
        }
      }}
    >
      <DialogTrigger
        render={<Button variant="ghost" size="icon-sm" />}
        aria-label="搜索项目和会话"
        title={
          /Mac|iPhone|iPad/.test(navigator.platform)
            ? "搜索项目和会话 · ⌘K"
            : "搜索项目和会话 · Ctrl+K"
        }
      >
        <HugeiconsIcon
          icon={Search01Icon}
          size={16}
          strokeWidth={1.65}
          aria-hidden="true"
        />
      </DialogTrigger>
      <DialogContent
        fadeOnly
        initialFocus={input}
        showCloseButton={false}
        className="dw-search-panel"
        overlayClassName="dw-search-backdrop bg-black/20"
      >
        <DialogTitle className="sr-only">搜索项目和会话</DialogTitle>
        <div className="dw-search-field">
          <HugeiconsIcon icon={Search01Icon} size={17} aria-hidden="true" />
          <input
            ref={input}
            role="combobox"
            aria-autocomplete="list"
            aria-label="搜索项目和会话"
            aria-controls={id}
            aria-expanded
            aria-activedescendant={active >= 0 ? id + active : undefined}
            placeholder="搜索会话和项目"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setIndex(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
                return
              if (e.key === "Enter") {
                e.preventDefault()
                choose(active)
              }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault()
                if (selectable.length)
                  setIndex(
                    selectable[
                      (selectable.indexOf(active) +
                        (e.key === "ArrowDown" ? 1 : -1) +
                        selectable.length) %
                        selectable.length
                    ]
                  )
              }
            }}
          />
        </div>
        <div
          ref={list}
          role="listbox"
          id={id}
          aria-label="搜索结果"
          className="dw-search-results"
          onMouseDown={(e) => e.preventDefault()}
        >
          {options.map((o, i) => (
            <div key={o.key}>
              {o.group !== options[i - 1]?.group && (
                <p className="dw-search-heading">{o.group}</p>
              )}
              <button
                type="button"
                role="option"
                id={id + i}
                aria-selected={i === active}
                disabled={busy || o.disabled}
                tabIndex={-1}
                title={o.path || o.title}
                data-archived={o.archived || undefined}
                className="dw-search-option"
                onMouseMove={() => setIndex(i)}
                onClick={() => choose(i)}
              >
                <HugeiconsIcon
                  icon={o.icon}
                  size={15}
                  strokeWidth={1.6}
                  aria-hidden="true"
                />
                <span className="dw-search-title">
                  <Highlight text={o.title} query={q} />
                </span>
                {o.detail && (
                  <small>
                    <Highlight text={o.detail} query={q} />
                  </small>
                )}
                {o.archived && <span className="dw-search-tag">已归档</span>}
              </button>
            </div>
          ))}
          {!options.length && (
            <p className="dw-search-empty" role="status">
              {q ? "没有匹配的会话和项目" : "暂无会话"}
            </p>
          )}
          {found.length > 50 && (
            <p className="dw-search-more">
              还有 {found.length - 50} 个会话没列出，继续输入缩小范围
            </p>
          )}
        </div>
        <div className="dw-search-footer" aria-hidden="true">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd>选择
          </span>
          <span>
            <kbd>↵</kbd>打开
          </span>
          <span>
            <kbd>esc</kbd>关闭
          </span>
        </div>
      </DialogContent>
    </Dialog>
  )
}
