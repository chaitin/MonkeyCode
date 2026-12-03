import { useEffect, useId, useRef, useState } from "react"
import { ArrowRight01Icon, ComputerIcon, MonitorCloudIcon, ServerStack01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { useAuth } from "@/hooks/use-auth"
import { restoreDeviceGrant, validMachineId } from "@/lib/workspace-oauth"
import { listWorkspaceDevices } from "@/lib/workspace-devices"

type OpenDevice = (machineId: string, name: string, platform?: string) => Promise<void>
type Page = "choose" | "desktop" | "standalone" | "existing"
const titles: Record<Page, string> = { choose: "添加设备", desktop: "通过桌面客户端接入", standalone: "独立运行", existing: "通过设备 ID 连接" }

function ConnectById({ user, active, onBack, onOpen }: { user: string; active: boolean; onBack(): void; onOpen: OpenDevice }) {
  const id = useId()
  const [value, setValue] = useState("")
  const [error, setError] = useState("")
  const [waiting, setWaiting] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => { pending.current?.abort(); pending.current = null }, [active])

  async function connect() {
    if (pending.current) return
    const machine = value.trim().toLowerCase()
    if (!validMachineId(machine)) { setError("请输入完整的设备 ID。"); return }
    const controller = new AbortController()
    pending.current = controller
    setWaiting(true)
    setError("")
    const timeout = window.setTimeout(() => controller.abort(), 60_000)
    try {
      while (!controller.signal.aborted) {
        const grant = restoreDeviceGrant(user)
        if (!grant) throw new Error("请先完成工作台授权，再连接设备。")
        const rows = await listWorkspaceDevices(grant.token, controller.signal)
        if (controller.signal.aborted) break
        const device = rows.find(row => row.machine_id.toLowerCase() === machine)
        if (device) {
          if (device.deployment_mode !== "standalone") throw new Error("此设备未使用独立运行方式，请从设备列表打开。")
          if (device.status === "auth_required" || device.status === "revoked") throw new Error("该设备需要重新授权，请在目标设备上完成授权后重试。")
          if (device.status === "online") {
            if (!device.execution_supported || device.remote_access_state !== "enabled") throw new Error("该设备暂不可访问，请检查远程访问状态和版本。")
            await onOpen(machine, device.display_name || machine, device.platform)
            return
          }
        }
        await new Promise<void>(resolve => {
          const finish = () => { clearTimeout(timer); controller.signal.removeEventListener("abort", finish); resolve() }
          const timer = window.setTimeout(finish, 3000)
          controller.signal.addEventListener("abort", finish, { once: true })
        })
      }
    } catch (reason) {
      if (pending.current === controller && !controller.signal.aborted) setError(reason instanceof Error && !(reason instanceof TypeError) ? reason.message : "暂时无法连接该设备，请稍后重试。")
    } finally {
      clearTimeout(timeout)
      if (pending.current === controller) {
        if (controller.signal.aborted) setError("尚未找到已上线的设备，请确认设备 ID、授权账号和服务器网络后重试。")
        pending.current = null
        setWaiting(false)
      }
    }
  }
  return <form className="space-y-5 text-sm" onSubmit={event => { event.preventDefault(); void connect() }}>
    <label className="sr-only" htmlFor={id}>设备 ID</label>
    <Input id={id} value={value} maxLength={36} disabled={waiting} autoFocus autoComplete="off" spellCheck={false} placeholder="粘贴安装终端中的设备 ID" onChange={event => { setValue(event.target.value); setError("") }} />
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {waiting && <p role="status" className="text-muted-foreground">正在等待该设备上线…</p>}
    <div className="flex items-center justify-between gap-2">
      <Button type="button" variant="ghost" onClick={onBack}>返回</Button>
      <div className="ml-auto flex gap-2">
        {waiting && <Button type="button" variant="ghost" onClick={() => { pending.current?.abort(); pending.current = null; setWaiting(false) }}>取消等待</Button>}
        <Button type="submit" disabled={waiting || !value.trim()}>打开设备</Button>
      </div>
    </div>
  </form>
}

export function AddWorkspaceDevice({ user, onCreateCloud, onRefresh, onOpen }: {
  user: string; onCreateCloud?: () => void; onRefresh(): void; onOpen: OpenDevice
}) {
  const { user: account } = useAuth()
  const [open, setOpen] = useState(false)
  const createAfterClose = useRef(false)
  const [page, setPage] = useState<Page>("choose")
  const [arch, setArch] = useState<"x64" | "arm64">("x64")
  const reset = () => { setPage("choose"); setArch("x64") }
  const changeOpen = (next: boolean) => { if (next) reset(); setOpen(next) }
  const showAccount = page === "desktop" || page === "existing"
  const choices = [
    ...(onCreateCloud ? [{ label: "申请云电脑", icon: MonitorCloudIcon, select: () => { createAfterClose.current = true; changeOpen(false) } }] : []),
    { label: "桌面客户端", icon: ComputerIcon, select: () => setPage("desktop") },
    { label: "独立运行", icon: ServerStack01Icon, select: () => setPage("standalone") },
  ]
  return <Dialog open={open} onOpenChange={changeOpen} onOpenChangeComplete={next => {
    if (!next && createAfterClose.current) {
      createAfterClose.current = false
      onCreateCloud?.()
    }
  }}>
    <DialogTrigger render={<Button type="button" size="sm" />}>添加设备</DialogTrigger>
    <DialogContent className="sm:max-w-md" closeLabel="关闭">
      <DialogHeader>
        <DialogTitle>{titles[page]}</DialogTitle>
        <DialogDescription className={showAccount ? "truncate text-xs" : "sr-only"} title={location.origin}>{account?.name || user} · {location.host}</DialogDescription>
      </DialogHeader>
      {page === "choose" && <div className="space-y-2">
        {choices.map(choice => <Button key={choice.label} variant="outline" className="h-auto min-h-14 w-full justify-start gap-3 px-4 py-3" onClick={choice.select}>
          <HugeiconsIcon icon={choice.icon} className="size-5 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 flex-1 whitespace-normal text-left">{choice.label}</span>
          <HugeiconsIcon icon={ArrowRight01Icon} className="ml-auto text-muted-foreground" aria-hidden="true" />
        </Button>)}
        <Button variant="ghost" className="mt-2 w-full font-normal text-muted-foreground" onClick={() => setPage("existing")}>通过设备 ID 连接</Button>
      </div>}
      {page === "desktop" && <p className="text-sm leading-relaxed">在另一台设备安装桌面客户端，登录同一账号，并开启「设置 → 设备 → 远程访问」。</p>}
      {page === "standalone" && <div className="space-y-4">
        <div role="group" aria-label="目标设备架构" className="space-y-2">
          <p className="text-sm text-muted-foreground">目标设备架构</p>
          <div className="flex gap-2">{(["x64", "arm64"] as const).map(value => <Button key={value} size="sm" variant={arch === value ? "default" : "outline"} aria-pressed={arch === value} onClick={() => setArch(value)}>Linux {value === "arm64" ? "ARM64" : "x64"}</Button>)}</div>
        </div>
        <p role="status" className="py-3 text-sm leading-relaxed text-muted-foreground">当前客户端未配置安装包下载，请联系管理员。</p>
      </div>}
      {page === "existing" && <ConnectById user={user} active={open} onOpen={onOpen} onBack={reset} />}
      {(page === "desktop" || page === "standalone") && <DialogFooter className="sm:justify-between">
        <Button variant="ghost" onClick={reset}>返回</Button>
        <Button onClick={() => { changeOpen(false); onRefresh() }}>查看已有设备</Button>
      </DialogFooter>}
    </DialogContent>
  </Dialog>
}
