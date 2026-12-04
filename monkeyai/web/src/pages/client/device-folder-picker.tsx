import { useEffect, useRef, useState, type RefObject } from "react"
import { LoaderCircle } from "lucide-react"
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
import type { FolderPage } from "@/lib/device-sidebar-actions"
import type { ReadFolder } from "./device-sidebar-dialog"

const createErrors: Record<string, string> = {
  directory_name_invalid:
    "请输入有效的文件夹名称，不能使用路径分隔符、. 或 ..。",
  directory_exists: "此名称已被占用，请换一个名称。",
  directory_permission_denied: "没有权限在此目录创建文件夹，请选择其他目录。",
  directory_create_failed: "创建文件夹失败，请检查磁盘空间和目录权限。",
}

export function DeviceFolderPicker({
  device,
  initial,
  read,
  createFolder,
  onFinish,
  returnFocus,
}: {
  device: string
  initial: string
  read: ReadFolder
  createFolder?: (path: string, name: string) => Promise<string>
  onFinish: (path: string | null) => void
  returnFocus?: RefObject<HTMLButtonElement | null>
}) {
  const [open, setOpen] = useState(true)
  const selection = useRef<string | null>(null)
  const [input, setInput] = useState(initial)
  const [query, setQuery] = useState<{
    path: string
    offsets: number[]
    revision?: string
  }>({ path: initial, offsets: [0] })
  const [page, setPage] = useState<FolderPage | null>(null)
  const [roots, setRoots] = useState<FolderPage["roots"]>([])
  const [folderName, setFolderName] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const creatingRef = useRef(false)
  const newFolderButton = useRef<HTMLButtonElement>(null)
  const [createError, setCreateError] = useState("")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const busy = loading || creating
  const currentDirectory = !!page && input === page.path
  useEffect(() => {
    let active = true
    void read(query.path, query.offsets.at(-1), query.revision)
      .then((next) => {
        if (!active) return
        setPage(next)
        setRoots(next.roots.filter((root) => !root.home))
        setInput(next.path)
      })
      .catch((e: unknown) => {
        if (active)
          setError(e instanceof Error ? e.message : "无法读取设备目录。")
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [read, query])
  function browse(path: string, offsets = [0], revision?: string) {
    setFolderName(null)
    setCreateError("")
    setLoading(true)
    setPage(null)
    setInput(path)
    setError("")
    setQuery({ path, offsets, revision })
  }
  function finish(path: string | null) {
    if (creatingRef.current) return
    selection.current = path
    setOpen(false)
  }
  function cancelCreate() {
    if (creatingRef.current) return
    setFolderName(null)
    setCreateError("")
    requestAnimationFrame(() => newFolderButton.current?.focus())
  }
  async function create() {
    if (
      !createFolder ||
      !page ||
      !currentDirectory ||
      !folderName?.trim() ||
      busy ||
      creatingRef.current
    )
      return
    creatingRef.current = true
    setCreating(true)
    setCreateError("")
    try {
      const created = await createFolder(page.path, folderName)
      browse(created)
    } catch (e) {
      const message = e instanceof Error ? e.message : "创建文件夹失败。"
      setCreateError(createErrors[message] ?? message)
    } finally {
      creatingRef.current = false
      setCreating(false)
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !creatingRef.current) setOpen(false)
      }}
      onOpenChangeComplete={(next) => {
        if (!next) onFinish(selection.current)
      }}
    >
      <DialogContent className="sm:max-w-xl" finalFocus={returnFocus}>
        <DialogHeader>
          <DialogTitle>选择文件夹</DialogTitle>
          <DialogDescription>
            在 {device} 上选择任务的工作目录。
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (input && !busy && folderName === null) browse(input)
          }}
        >
          <Input
            aria-label="设备文件夹路径"
            placeholder="输入设备上的文件夹路径"
            autoComplete="off"
            spellCheck={false}
            disabled={busy || folderName !== null}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <Button
            type="submit"
            variant="outline"
            disabled={busy || folderName !== null || !input}
          >
            打开
          </Button>
        </form>
        <nav aria-label="目录位置" className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => browse("")}
          >
            用户目录
          </Button>
          {roots.map((root) => (
            <Button
              key={root.path}
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              title={root.path}
              onClick={() => browse(root.path)}
            >
              {root.name}
            </Button>
          ))}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || !page?.parent}
            onClick={() => page?.parent && browse(page.parent)}
          >
            上一级
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => browse(page?.path ?? query.path)}
          >
            刷新
          </Button>
          <Button
            ref={newFolderButton}
            type="button"
            size="sm"
            variant="outline"
            disabled={
              busy || !createFolder || !currentDirectory || folderName !== null
            }
            title={
              !createFolder
                ? "当前设备不支持创建文件夹或未授予写入权限"
                : undefined
            }
            onClick={() => setFolderName("")}
          >
            新建文件夹
          </Button>
        </nav>
        {folderName !== null && (
          <form
            className="grid gap-2"
            aria-busy={creating}
            onSubmit={(event) => {
              event.preventDefault()
              void create()
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return
              event.stopPropagation()
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              event.preventDefault()
              cancelCreate()
            }}
          >
            <div className="flex gap-2">
              <Input
                autoFocus
                aria-label="文件夹名称"
                placeholder="文件夹名称"
                autoComplete="off"
                spellCheck={false}
                value={folderName}
                disabled={creating}
                onChange={(event) => {
                  setFolderName(event.target.value)
                  setCreateError("")
                }}
              />
              <Button
                type="button"
                variant="outline"
                disabled={creating}
                onClick={cancelCreate}
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={busy || !currentDirectory || !folderName.trim()}
              >
                {" "}
                {creating ? "正在创建…" : "创建"}
              </Button>
            </div>
            {createError && (
              <p role="alert" className="text-sm text-destructive">
                {createError}
              </p>
            )}
          </form>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div
          className="h-64 min-w-0 overflow-y-auto rounded-md border [scrollbar-color:var(--muted-foreground)_transparent] [&::-webkit-scrollbar-track]:bg-transparent"
          aria-busy={busy}
        >
          {loading ? (
            <div role="status" className="flex justify-center p-8">
              <LoaderCircle
                aria-hidden="true"
                className="size-4 animate-spin motion-reduce:animate-none"
              />
              <span className="sr-only">正在读取目录…</span>
            </div>
          ) : (
            !error &&
            page && (
              <ul aria-label="文件夹">
                {page.entries.map((entry) => (
                  <li key={entry.path}>
                    <button
                      type="button"
                      className="block w-full truncate px-3 py-2 text-left text-sm hover:bg-accent disabled:opacity-50"
                      title={entry.path}
                      disabled={creating}
                      onClick={() => browse(entry.path)}
                    >
                      {entry.name}
                    </button>
                  </li>
                ))}
                {!page.entries.length && (
                  <li className="p-4 text-sm text-muted-foreground">
                    此目录没有子文件夹。
                  </li>
                )}
              </ul>
            )
          )}
        </div>
        <nav
          aria-label="文件夹分页"
          className="grid grid-cols-[1fr_auto_1fr] items-center gap-2"
        >
          <Button
            type="button"
            className="justify-self-start"
            size="sm"
            variant="outline"
            disabled={busy || folderName !== null || query.offsets.length < 2}
            onClick={() =>
              browse(query.path, query.offsets.slice(0, -1), query.revision)
            }
          >
            上一页
          </Button>
          <span
            aria-live="polite"
            className="text-sm tabular-nums text-muted-foreground"
          >
            第 {query.offsets.length} 页
          </span>
          <Button
            type="button"
            className="justify-self-end"
            size="sm"
            variant="outline"
            disabled={busy || folderName !== null || page?.nextOffset == null}
            onClick={() => {
              if (page?.nextOffset != null)
                browse(
                  page.path,
                  [...query.offsets, page.nextOffset],
                  page.revision
                )
            }}
          >
            下一页
          </Button>
        </nav>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={creating}
            onClick={() => finish(null)}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={busy || folderName !== null || !currentDirectory}
            onClick={() => {
              if (page && input === page.path) finish(page.path)
            }}
          >
            选择此文件夹
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
