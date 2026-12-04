import { useRef, useState } from "react"
import { Folder } from "lucide-react"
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
import type { ReadFolder } from "./device-sidebar-dialog"
import { DeviceFolderPicker } from "./device-folder-picker"

const folderName = (path: string) =>
  path
    .trim()
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .at(-1)
    ?.slice(0, 80) ?? ""
const errors: Record<string, string> = {
  project_name_invalid: "请输入有效的项目名称。",
  project_folder_invalid: "目录不可用，请选择设备上已有的文件夹。",
  project_folder_exists: "该目录已关联项目，请从项目列表中选择。",
}

export function DeviceProjectDialog({
  pickOnly,
  device,
  initialFolder,
  read,
  canBrowse,
  createFolder,
  onClose,
  onPick,
  onCreate,
  onCreated,
}: {
  pickOnly: boolean
  device: string
  initialFolder: string
  read: ReadFolder
  canBrowse: boolean
  createFolder?: (path: string, name: string) => Promise<string>
  onClose: () => void
  onPick: (path: string) => void
  onCreate: (name: string, cwd: string) => Promise<string>
  onCreated: (id: string) => void
}) {
  const [cwd, setCwd] = useState("")
  const [chosen, setChosen] = useState(false)
  const [name, setName] = useState("")
  const [open, setOpen] = useState(true)
  const [browsing, setBrowsing] = useState(false)
  const browseButton = useRef<HTMLButtonElement>(null)
  const created = useRef<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const lock = useRef(false)
  function changeFolder(path: string, picked = false) {
    setName((previous) =>
      !previous || previous === folderName(cwd) ? folderName(path) : previous
    )
    setCwd(path)
    setChosen(picked)
    setError("")
  }
  async function submit() {
    if (!open || browsing || lock.current || !cwd.trim() || !name.trim()) return
    lock.current = true
    setBusy(true)
    setError("")
    try {
      created.current = await onCreate(name.trim(), chosen ? cwd : cwd.trim())
      setOpen(false)
    } catch (e) {
      const message =
        e instanceof Error ? e.message : "创建失败，请核对设备上的项目列表。"
      setError(errors[message] ?? message)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  if (pickOnly)
    return (
      <DeviceFolderPicker
        device={device}
        initial={initialFolder}
        read={read}
        createFolder={createFolder}
        onFinish={(path) => {
          if (path !== null) onPick(path)
          onClose()
        }}
      />
    )
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !browsing && !lock.current) setOpen(false)
      }}
      onOpenChangeComplete={(next) => {
        if (next) return
        if (created.current !== null) onCreated(created.current)
        onClose()
      }}
    >
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto sm:max-w-md"
        showCloseButton={!busy}
      >
        <DialogHeader>
          <DialogTitle>创建项目</DialogTitle>
          <DialogDescription>
            输入或选择项目文件夹并为项目命名，项目下的新任务将使用该目录。
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <div className="grid gap-1 text-sm">
            <label htmlFor="device-project-folder">项目文件夹</label>
            <span className="flex gap-2">
              <Input
                id="device-project-folder"
                autoFocus
                required
                value={cwd}
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                placeholder="输入设备上的文件夹路径"
                onChange={(e) => changeFolder(e.target.value)}
              />
              <Button
                ref={browseButton}
                type="button"
                variant="outline"
                aria-haspopup="dialog"
                disabled={busy || !canBrowse}
                title={
                  !canBrowse
                    ? "当前连接不支持浏览设备目录，请手动输入路径。"
                    : undefined
                }
                onClick={() => setBrowsing(true)}
              >
                <Folder size={16} />
                选择…
              </Button>
            </span>
          </div>
          <label className="grid gap-1 text-sm">
            项目名称
            <Input
              required
              value={name}
              maxLength={80}
              disabled={busy}
              placeholder="输入项目名称"
              onChange={(e) => {
                setName(e.target.value)
                setError("")
              }}
            />
          </label>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              disabled={busy || !cwd.trim() || !name.trim()}
            >
              {busy ? "正在创建…" : "创建项目"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
      {browsing && (
        <DeviceFolderPicker
          device={device}
          initial={cwd.trim()}
          read={read}
          createFolder={createFolder}
          returnFocus={browseButton}
          onFinish={(path) => {
            if (path !== null) changeFolder(path, true)
            setBrowsing(false)
          }}
        />
      )}
    </Dialog>
  )
}
