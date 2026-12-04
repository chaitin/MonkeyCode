import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { canPowerChange, changeEnvironmentPower, CloudError, type Environment, type PowerAction } from "@/lib/workspace-cloud"
import { restoreDeviceGrant } from "@/lib/workspace-oauth"

type Options = {
  user: string
  clouds: Environment[] | null
  enabled: boolean
  beforeSend(): void
  onUpdated(env: Environment): void
  refresh(): void
}

export function useCloudPower({ user, clouds, enabled, beforeSend, onUpdated, refresh }: Options) {
  const [intent, setIntent] = useState<{ env: Environment; action: PowerAction } | null>(null)
  const [open, setOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState("")
  const sending = useRef(false)
  const opener = useRef<HTMLElement | null>(null)
  const canChange = enabled && !submitting
  const target = clouds?.find(env => env.id === intent?.env.id)
  const stillValid = !!(intent && target && target.generation === intent.env.generation && canPowerChange(target, intent.action))

  function ask(env: Environment, action: PowerAction, trigger: HTMLElement | null) {
    if (!canChange || sending.current || !canPowerChange(env, action)) return
    opener.current = trigger
    setIntent({ env, action }); setError(""); setOpen(true)
  }

  async function confirm() {
    if (!open || !intent || !stillValid || !canChange || sending.current) return
    const grant = restoreDeviceGrant(user)
    if (!grant || grant.canManageEnvironments === false) { setError("当前授权不能管理云电脑，请重新授权。"); return }
    sending.current = true; setSubmitting(true); setError("")
    beforeSend()
    try {
      onUpdated(await changeEnvironmentPower(grant.token, intent.env, intent.action))
      setOpen(false)
    } catch (reason) {
      setError(reason instanceof CloudError ? reason.message : "未能确认操作结果。请核对刷新后的状态，再决定是否重试。")
    } finally {
      sending.current = false; setSubmitting(false); refresh()
    }
  }

  const label = intent?.action === "start" ? "启动" : "停止"
  const dialog = <Dialog open={open} onOpenChange={value => { if (!value && !sending.current) setOpen(false) }} onOpenChangeComplete={value => { if (!value) setIntent(null) }}>
    {intent && <DialogContent closeLabel="关闭" showCloseButton={!submitting} finalFocus={opener}>
      <DialogHeader><DialogTitle className="break-words pe-8">{label}“{intent.env.name}”？</DialogTitle>
        <DialogDescription>{intent.action === "start" ? "收费云电脑启动时预付一小时。同一台云电脑在已付费时段内重启不会重复扣费。" : "停止后，正在运行的任务和连接会中断。持久目录会保留，已付费时段不退款。之后可以再次启动。"}</DialogDescription>
      </DialogHeader>
      {intent.action === "start" && intent.env.billing && intent.env.billing.state !== "disabled" && <p className="text-sm">每小时 {intent.env.billing.hourly_credits} 积分</p>}
      {(error || (!stillValid && open && !submitting)) && <p role="alert" className="text-sm text-destructive">{error || "设备状态已变化，请关闭窗口后重新确认。"}</p>}
      <DialogFooter><Button variant="outline" disabled={submitting} onClick={() => setOpen(false)}>取消</Button>
        <Button loading={submitting} disabled={!canChange || !stillValid} onClick={() => void confirm()}>{label}</Button></DialogFooter>
    </DialogContent>}
  </Dialog>
  return { ask, canChange, dialog }
}
