import { useEffect, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowDown01Icon, ArrowRight01Icon, BubbleChatIcon, Cancel01Icon, Download04Icon, File01Icon,
  Folder01Icon, FolderOpenIcon, RefreshIcon, Search01Icon, SidebarRight01Icon,
} from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import type { DeviceChannel } from "@/lib/device-connection"
import { isRecord } from "@/lib/device-models"
import { saveDeviceBlob, type FilePanelRequest } from "@/lib/device-chat-files"
import { ChatFileCard, type ChatFileActions } from "./device-chat-files"

type Entry = { path: string; name: string; kind: "file" | "directory" | "symlink" }
type TreeProps = { channel: DeviceChannel; session: string; selected: string; select(path: string): void }

const validPart = (s: string) => !!s && s !== "." && s !== ".." && !/[\\/\p{Cc}]/u.test(s)

function Entries({ channel, session, selected, select, directory, query = "" }: TreeProps & { directory: string; query?: string }) {
  const [entries, setEntries] = useState<Entry[]>([])
  const [page, setPage] = useState({ offset: 0, attempt: 0 })
  const [next, setNext] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [expanded, setExpanded] = useState(new Set<string>())
  useEffect(() => {
    let active = true
    const timer = window.setTimeout(async () => {
      try {
        const data = query
          ? await channel.request("_monkeyai/workspace/search", { sessionId: session, query, limit: 100 })
          : await channel.request("_monkeyai/workspace/list", { sessionId: session, path: directory, offset: page.offset })
        if (!active) return
        if (!isRecord(data) || !Array.isArray(data.entries)) throw new Error()
        const rows: Entry[] = []
        for (const row of data.entries) {
          if (!isRecord(row) || (row.kind !== "directory" && row.kind !== "file" && row.kind !== "symlink")) continue
          const name = query ? row.path : row.name
          if (typeof name !== "string" || !(query ? name.split("/").every(validPart) : validPart(name))) continue
          // 列表里的 path 是设备绝对路径；用已浏览的层级构造下载协议所需的相对路径。
          rows.push({ name, kind: row.kind, path: directory ? directory + "/" + name : name })
        }
        setEntries(old => [...new Map([...(page.offset ? old : []), ...rows].map(row => [row.path, row])).values()])
        setNext(!query && typeof data.nextOffset === "number" && Number.isSafeInteger(data.nextOffset) && data.nextOffset > page.offset ? data.nextOffset : null)
      } catch {
        if (active) setFailed(true)
      } finally {
        if (active) setLoading(false)
      }
    }, query ? 180 : 0)
    return () => { active = false; window.clearTimeout(timer) }
  }, [channel, session, query, directory, page])
  function load(offset: number) {
    setFailed(false)
    setLoading(true)
    setPage(old => ({ offset, attempt: old.attempt + 1 }))
  }
  return <>
    <ul className="df-rows">{entries.map(row => {
      const folder = row.kind === "directory", open = expanded.has(row.path)
      return <li key={row.path}>
        <button type="button" className="df-row" title={row.path} disabled={row.kind === "symlink"}
          aria-expanded={folder ? open : undefined} aria-current={!folder && selected === row.path ? "true" : undefined}
          onClick={() => folder ? setExpanded(old => {
            const updated = new Set(old)
            if (open) updated.delete(row.path); else updated.add(row.path)
            return updated
          }) : select(row.path)}>
          <HugeiconsIcon icon={open ? ArrowDown01Icon : ArrowRight01Icon} size={11} className={folder ? undefined : "invisible"} />
          <HugeiconsIcon icon={folder ? (open ? FolderOpenIcon : Folder01Icon) : File01Icon} size={15} />
          <span>{row.name}</span>
        </button>
        {folder && open && <div className="df-branch"><Entries channel={channel} session={session} selected={selected} select={select} directory={row.path} /></div>}
      </li>
    })}</ul>
    {loading ? <p className="df-note" role="status">正在加载…</p>
      : failed ? <div className="df-note" role="alert">{query ? "搜索失败" : "目录读取失败"} <Button variant="ghost" size="xs" onClick={() => load(page.offset)}>重试</Button></div>
      : !entries.length ? <p className="df-note">{query ? "没有匹配的文件" : "空目录"}</p>
      : next !== null && <Button variant="ghost" size="xs" onClick={() => load(next)}>加载更多</Button>}
  </>
}

export function DeviceFilesPanel({ channel, session, open, download, onReturnToChat, target, onTarget, fileActions }: {
  target?: FilePanelRequest; onTarget(target?: FilePanelRequest): void; fileActions?: ChatFileActions
  channel: DeviceChannel; session: string; open: boolean; download: NonNullable<DeviceChannel["download"]>; onReturnToChat(): void
}) {
  const selected = target && "path" in target ? target.path : ""
  const overview = target && "files" in target ? target.files : undefined
  const fileTree = useRef<HTMLElement>(null)
  const [query, setQuery] = useState("")
  const [revision, refresh] = useState(0)
  const [browse, setBrowse] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const pane = useRef<HTMLElement>(null)
  const active = useRef(false)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  useEffect(() => {
    if (open) pane.current?.focus({ preventScroll: true })
  }, [open])
  useEffect(() => { setBrowse(!target); setError("") }, [target])
  function select(path: string) {
    if (busy) return
    onTarget({ path })
  }
  async function save() {
    if (!selected || busy) return
    setBusy(true); setError("")
    try {
      const blob = await download(session, selected)
      if (!active.current) return
      saveDeviceBlob(blob, selected)
    } catch (e) {
      if (active.current) setError(e instanceof Error ? e.message : "下载失败，请重试。")
    } finally { if (active.current) setBusy(false) }
  }
  return <aside className="df-panel" hidden={!open} aria-label="工作区文件" tabIndex={-1} ref={pane} onKeyDown={e => {
    if (e.key === "Escape" && !e.defaultPrevented) { e.stopPropagation(); onReturnToChat() }
  }}>
    <header className="df-title">
      <button type="button" className="df-chat-restore" title="回到对话" onClick={onReturnToChat}>
        <HugeiconsIcon icon={BubbleChatIcon} size={14} strokeWidth={1.6} aria-hidden="true" /><span>对话</span>
      </button>
      <button type="button" className="df-file-tool" aria-pressed={open} onClick={() => {
        if (overview) onTarget()
        setBrowse(true)
        requestAnimationFrame(() => fileTree.current?.focus({ preventScroll: true }))
      }}>
        <HugeiconsIcon icon={Folder01Icon} size={15} aria-hidden="true" /><span>文件</span>
      </button>
      <Button variant="ghost" size="icon-xs" className="ml-auto" title="关闭文件面板" aria-label="关闭文件面板" onClick={onReturnToChat}>
        <HugeiconsIcon icon={Cancel01Icon} size={14} aria-hidden="true" />
      </Button>
    </header>
    <div className="df-body" data-browse={browse}>
      {!overview && <nav className="df-tree" aria-label="工作区目录" ref={fileTree} tabIndex={-1}>
        <div className="df-toolbar"><strong>工作区文件</strong>
          <Button className="ml-auto" variant="ghost" size="icon-xs" title="刷新目录" aria-label="刷新目录" onClick={() => refresh(n => n + 1)}><HugeiconsIcon icon={RefreshIcon} size={14} /></Button>
        </div>
        <label className="df-search"><HugeiconsIcon icon={Search01Icon} size={14} /><input type="search" maxLength={256} aria-label="搜索工作区文件" placeholder="搜索文件" value={query} onChange={e => setQuery(e.target.value)} /></label>
        <div className="df-scroll"><Entries key={JSON.stringify([query.trim(), revision])} directory="" query={query.trim()} selected={selected} select={select} channel={channel} session={session} /></div>
      </nav>}
      <section className="df-reader" aria-label="所选文件">
        <div className="df-toolbar">
          {!overview && <Button className="df-back" variant="ghost" size="icon-xs" title="返回文件目录" aria-label="返回文件目录" onClick={() => setBrowse(true)}><HugeiconsIcon icon={SidebarRight01Icon} size={16} /></Button>}
          {overview ? <div className="dc-overview-heading"><h2>交付成果</h2><Button variant="ghost" size="sm" onClick={() => onTarget()}>工作区文件</Button></div> : <strong title={selected}>{selected.split("/").pop() || "文件"}</strong>}
          {selected && <Button variant="ghost" size="icon-xs" className="ml-auto" title="下载到本地" aria-label="下载到本地" disabled={busy} onClick={() => void save()}><HugeiconsIcon icon={Download04Icon} size={15} /></Button>}
        </div>
        {overview ? <ul className="dc-result-grid" aria-label="交付成果">{overview.map(file => <li key={file.id}><ChatFileCard file={file} delivery actions={fileActions} /></li>)}</ul> : <div className="df-detail"><HugeiconsIcon icon={File01Icon} size={26} />
          {selected ? <><strong>{selected.split("/").pop()}</strong><small>{selected}</small><p>{busy ? "正在下载…" : "可下载到本地查看"}</p></> : <p>从目录中选择文件</p>}
          {error && <p className="text-destructive" role="alert">{error}</p>}
        </div>}
      </section>
    </div>
  </aside>
}
