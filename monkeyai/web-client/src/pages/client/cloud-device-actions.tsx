import { useEffect, useRef, useState } from "react"
import { MonitorCloudIcon, MoreHorizontalIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { CloudError, cloudMenuItems, cloudOperations, cloudRuntime, type CloudMenuAction, type Environment } from "@/lib/workspace-cloud"

const names: Record<CloudMenuAction, string> = { details: "详情与操作记录", runtime: "版本更新", stop: "停止", delete: "删除" }
const operationNames: Record<string, string> = { running: "启动", stopped: "停止", deleted: "删除" }
const outcomes: Record<string, string> = { pending: "进行中", succeeded: "已完成", failed: "失败", superseded: "已被后续操作替代" }

type View = "details" | "runtime"
type ReadResult = { history: Awaited<ReturnType<typeof cloudOperations>> } | { runtime: Awaited<ReturnType<typeof cloudRuntime>> }

function ReadPanel({ env, view, status, token }: { env: Environment; view: View; status: string; token?: string }) {
  const [page, setPage] = useState(1)
  const [data, setData] = useState<ReadResult | null>(null)
  const [error, setError] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      setError(""); setData(null)
      try {
        if (!token) throw new Error("工作台授权已失效，请重新授权。")
        const result = view === "details"
          ? { history: await cloudOperations(token, env.id, page, controller.signal) }
          : { runtime: await cloudRuntime(token, env.id, controller.signal) }
        if (!controller.signal.aborted) setData(result)
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof CloudError && reason.status === 404 && view === "runtime" ? "无法获取这台云电脑的版本信息。" : reason instanceof Error && !(reason instanceof TypeError) ? reason.message : "暂时无法读取，请关闭后重试。")
      }
    }
    void load()
    return () => controller.abort()
  }, [env.id, token, view, page])
  const resource = env.spec?.resource
  return <>
    <DialogHeader className="flex-row items-center gap-3 border-b border-border/60 py-5 pl-6 pr-16">
      <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground"><HugeiconsIcon icon={MonitorCloudIcon} size={22} aria-hidden="true" /></span>
      <div className="min-w-0 space-y-1"><DialogTitle className="break-words text-xl font-semibold">{view === "details" ? env.name : names.runtime}</DialogTitle>
        <DialogDescription className="text-xs">{view === "runtime" && env.name + " · "}{status}</DialogDescription></div>
    </DialogHeader>
    <div role="region" aria-label={names[view]} className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-6 py-5 text-sm">
      {view === "details" && <>
        {resource && <div className="rounded-xl bg-muted px-4 py-3"><p className="text-xs text-muted-foreground">配置</p><p>{resource.cpu_millis / 1000} 核 · {Number((resource.memory_bytes / 1024 ** 3).toFixed(2))} GiB 内存</p></div>}
        <h3 className="font-medium">操作记录</h3>
      </>}
      {error ? <p role="alert" className="text-destructive">{error}</p> : !data ? <p role="status" className="text-muted-foreground">正在读取…</p> : "runtime" in data ? <>
        <p>当前版本：{data.runtime.current_version || env.runtime_version || "未确认"}</p>
        {data.runtime.latest_version && <p>最新版本：{data.runtime.latest_version}</p>}
        {data.runtime.operation?.status === "pending" ? <p role="status">更新进行中</p> : data.runtime.update_available ? <p>{data.runtime.can_update ? "有可用更新。" : data.runtime.reason || "当前暂不可更新。"}</p> : data.runtime.current_version && data.runtime.latest_version && <p>{data.runtime.current_version === data.runtime.latest_version ? "已是最新版本。" : "暂无可用更新。"}</p>}
      </> : <>
        {data.history.length ? <ul className="divide-y">{data.history.map(op => <li key={op.id} className="flex justify-between gap-3 py-2"><span>{op.kind === "runtime_upgrade" ? "版本更新" : op.kind === "create" ? "创建" : operationNames[op.desired] || op.desired} · {outcomes[op.status] || op.status}</span><time className="text-xs text-muted-foreground" dateTime={op.created_at}>{new Date(op.created_at).toLocaleString()}</time></li>)}</ul> : <p className="text-muted-foreground">暂无操作记录</p>}
        {(page > 1 || data.history.length === 20) && <div className="flex items-center justify-end gap-2"><Button size="sm" variant="ghost" disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</Button>第 {page} 页<Button size="sm" variant="ghost" disabled={data.history.length < 20} onClick={() => setPage(page + 1)}>下一页</Button></div>}
      </>}
    </div>
  </>
}

export function CloudDeviceActions({ env, status, token, canChange, onStop }: { env: Environment; status: string; token?: string; canChange: boolean; onStop(opener: HTMLButtonElement | null): void }) {
  const [selected, select] = useState<Exclude<CloudMenuAction, "stop"> | null>(null)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const items = cloudMenuItems(env, canChange)
  const available = items.some(item => item.action === selected)
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger ref={trigger} render={<Button type="button" variant="ghost" size="icon-sm" />} aria-label={"管理“" + env.name + "”"}><HugeiconsIcon icon={MoreHorizontalIcon} size={16} aria-hidden="true" /></DropdownMenuTrigger>
      <DropdownMenuContent fadeOnly align="end" className="min-w-40">{items.map(item => <DropdownMenuItem key={item.action} disabled={item.disabled} onClick={() => {
        if (item.action === "stop") { onStop(trigger.current); return }
        select(item.action); setOpen(true)
      }}>{names[item.action]}</DropdownMenuItem>)}</DropdownMenuContent>
    </DropdownMenu>
    <Dialog open={open && available} onOpenChange={setOpen} onOpenChangeComplete={value => { if (!value) { setOpen(false); select(null) } }}>
      {selected && (selected === "details" || selected === "runtime" ? <DialogContent closeLabel="关闭" finalFocus={trigger} className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[30rem]">
        <ReadPanel key={selected} env={env} view={selected} status={status} token={token} />
      </DialogContent> : <DialogContent closeLabel="关闭" finalFocus={trigger}><DialogHeader>
        <DialogTitle className="break-words pe-8">删除“{env.name}”？</DialogTitle><DialogDescription>删除后，任务和连接会中断，这台云电脑无法再次启动。持久目录会保留，容器系统层及其中的改动会删除。已付费时段不退款。</DialogDescription>
      </DialogHeader><DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>关闭</Button><Button disabled variant="destructive">删除</Button></DialogFooter></DialogContent>)}
    </Dialog>
  </>
}
