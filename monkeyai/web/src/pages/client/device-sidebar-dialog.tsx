import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import type {
  FolderPage,
  SidebarAction,
  SidebarActionResult,
} from "@/lib/device-sidebar-actions"

export type SidebarPrompt =
  | {
      kind:
        | "renameProject"
        | "renameSession"
        | "relocate"
        | "removeProject"
        | "browse"
      id: string
      name: string
      cwd: string
      userTitle?: boolean
    }
  | { kind: "delete"; ids: string[]; name: string; operationId: string }
export type ReadFolder = (
  path: string,
  offset?: number,
  revision?: string
) => Promise<FolderPage>
const message = (error: unknown) =>
  error instanceof Error ? error.message : "无法完成操作。"

function FolderBrowser({
  initial,
  read,
  onPick,
}: {
  initial: string
  read: ReadFolder
  onPick?: (path: string) => void
}) {
  const [query, load] = useState<{
    path: string
    offset?: number
    revision?: string
  }>({ path: initial })
  const [page, setPage] = useState<FolderPage | null>(null)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let active = true
    void read(query.path, query.offset, query.revision)
      .then((value) => {
        if (active)
          setPage((prev) =>
            query.offset &&
            prev?.path === value.path &&
            prev.revision === value.revision
              ? { ...value, entries: [...prev.entries, ...value.entries] }
              : value
          )
      })
      .catch((e) => {
        if (active) setError(message(e))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [query, read])
  function go(path: string, offset?: number, revision?: string) {
    setLoading(true)
    setError("")
    if (!offset) setPage(null)
    load({ path, offset, revision })
  }
  return (
    <div className="grid min-w-0 gap-2" aria-busy={loading}>
      <p className="break-all rounded bg-muted px-3 py-2 text-sm">
        {page?.path || query.path || "设备目录"}
      </p>
      {loading && <p role="status">正在读取目录…</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => go(query.path, query.offset, query.revision)}
          >
            重试
          </button>
          {" · "}
          <button type="button" className="underline" onClick={() => go("")}>
            返回设备主目录
          </button>
        </p>
      )}
      {page && (
        <>
          <div className="max-h-52 overflow-y-auto" aria-label="设备文件夹">
            {page.parent && (
              <Button
                type="button"
                variant="ghost"
                disabled={loading}
                onClick={() => go(page.parent!)}
              >
                上一级
              </Button>
            )}
            {page.entries.map((entry) => (
              <button
                type="button"
                key={entry.path}
                disabled={loading}
                className="block w-full truncate rounded px-3 py-1.5 text-left hover:bg-muted"
                title={entry.path}
                onClick={() => go(entry.path)}
              >
                {entry.name}
              </button>
            ))}
            {!page.entries.length && !loading && (
              <p className="px-3 text-xs text-muted-foreground">没有子文件夹</p>
            )}
            {page.nextOffset !== null && (
              <Button
                type="button"
                variant="ghost"
                disabled={loading}
                onClick={() => go(page.path, page.nextOffset!, page.revision)}
              >
                加载更多
              </Button>
            )}
          </div>
          {onPick && (
            <Button
              type="button"
              variant="outline"
              disabled={loading}
              onClick={() => onPick(page.path)}
            >
              使用此文件夹
            </Button>
          )}
        </>
      )}
    </div>
  )
}

export function SidebarDialog({
  target,
  act,
  read,
  canBrowseFolders,
  close,
  returnTo,
}: {
  target: SidebarPrompt
  act: (op: SidebarAction) => Promise<SidebarActionResult>
  read: ReadFolder
  canBrowseFolders: boolean
  close: () => void
  returnTo: HTMLElement | null
}) {
  const relocating = target.kind === "relocate",
    browsing = target.kind === "browse",
    destructive = target.kind === "removeProject" || target.kind === "delete"
  const [value, setValue] = useState(relocating ? target.cwd : target.name)
  const [open, setOpen] = useState(true)
  const [picker, setPicker] = useState(browsing),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("")
  const cancel = useRef<HTMLButtonElement>(null),
    input = useRef<HTMLInputElement>(null),
    lock = useRef(false)
  const title =
    target.kind === "renameSession"
      ? "重命名会话"
      : target.kind === "renameProject"
        ? "重命名项目"
        : relocating
          ? "重新指定「" + target.name + "」的文件夹"
          : browsing
            ? "打开工作区目录"
            : target.kind === "removeProject"
              ? "移除项目「" + target.name + "」？"
              : "删除" +
                (target.kind === "delete" && target.ids.length > 1
                  ? "这 " + target.ids.length + " 个会话"
                  : "会话「" + target.name + "」") +
                "？"
  async function submit(text: string) {
    if (!open || lock.current || target.kind === "browse") return
    lock.current = true
    setBusy(true)
    setError("")
    try {
      if (target.kind === "delete")
        await act({
          kind: "delete",
          ids: target.ids,
          operationId: target.operationId,
        })
      else if (target.kind === "removeProject")
        await act({ kind: target.kind, id: target.id })
      else await act({ kind: target.kind, id: target.id, value: text })
      setOpen(false)
    } catch (e) {
      setError(message(e))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!lock.current) setOpen(o)
      }}
      onOpenChangeComplete={(o) => {
        if (!o) close()
      }}
    >
      <DialogContent
        fadeOnly
        className="sm:max-w-md"
        showCloseButton={false}
        initialFocus={destructive || browsing ? cancel : input}
        finalFocus={() => (returnTo?.isConnected ? returnTo : true)}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {destructive && (
            <DialogDescription>
              {target.kind === "removeProject"
                ? "只从侧栏移除项目。设备上的文件夹和项目里的会话都会保留。"
                : "会话记录将从设备删除，无法撤销。工作区文件会保留。"}
            </DialogDescription>
          )}
          {browsing && (
            <DialogDescription>
              正在浏览执行设备上的文件夹，不会打开本机的文件管理器。
            </DialogDescription>
          )}
          {relocating && (
            <DialogDescription>
              项目名称和会话不变。下次运行时使用新目录。
              {!canBrowseFolders &&
                "当前连接不支持浏览目录，请手动输入设备路径。"}
            </DialogDescription>
          )}
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (!browsing && (destructive || value.trim()))
              void submit(value.trim())
          }}
        >
          {!browsing && !destructive && (
            <label className="grid gap-1 text-sm">
              {relocating ? "设备目录" : "名称"}
              <Input
                ref={input}
                value={value}
                maxLength={relocating ? undefined : 120}
                disabled={busy}
                onChange={(e) => {
                  setValue(e.target.value)
                  setError("")
                }}
              />
            </label>
          )}
          {relocating && (
            <Button
              type="button"
              variant="outline"
              disabled={busy || !canBrowseFolders}
              onClick={() => setPicker(!picker)}
            >
              {picker ? "收起目录列表" : "浏览设备目录"}
            </Button>
          )}
          {picker &&
            canBrowseFolders &&
            (target.kind === "browse" || target.kind === "relocate") && (
              <FolderBrowser
                initial={relocating ? value.trim() : target.cwd}
                read={read}
                onPick={
                  relocating
                    ? (path) => {
                        setValue(path)
                        setPicker(false)
                      }
                    : undefined
                }
              />
            )}
          {error && (
            <p role="alert" className="break-all text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            {target.kind === "renameSession" && target.userTitle && (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => void submit("")}
              >
                恢复自动标题
              </Button>
            )}
            <Button
              type="button"
              ref={cancel}
              variant="outline"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              {browsing ? "关闭" : "取消"}
            </Button>
            {!browsing && (
              <Button
                type="submit"
                variant={destructive ? "destructive" : "default"}
                disabled={
                  busy ||
                  (!destructive && !value.trim()) ||
                  (relocating && value.trim() === target.cwd)
                }
              >
                {busy
                  ? "处理中…"
                  : target.kind === "delete"
                    ? "删除"
                    : target.kind === "removeProject"
                      ? "移除项目"
                      : "保存"}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
