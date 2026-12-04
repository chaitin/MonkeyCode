import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import type { DeviceChannel } from "@/lib/device-connection"
import { queueReceipt, type QueueState } from "@/lib/device-workspace"
import type { composerDrafts } from "./composer-drafts"

const labels: Record<QueueState, string> = {
  pending: "正在提交",
  accepted: "已受理",
  running: "正在处理",
  completed: "已确认",
  failed: "提交失败",
  outcome_unknown: "结果尚未确认",
  not_found: "执行设备暂未找到这次提交",
}
type Drafts = ReturnType<typeof composerDrafts>
type Row = ReturnType<Drafts["records"]>[number]

export function QueueRecovery({
  drafts,
  user,
  machine,
  channel,
  open,
  changed,
  submitting,
}: {
  drafts: Drafts
  user: string
  machine: string
  channel?: DeviceChannel
  open: (id: string) => void
  changed: () => void
  submitting?: string
}) {
  const rows = drafts
    .records(user, machine)
    .filter(
      (r) => !(r.session === submitting && r.entry.receiptState === "pending")
    )
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("")
  const live = useRef(channel)
  live.current = channel
  const unresolved = rows.filter(
    (r) =>
      r.entry.pendingOperation &&
      !["completed", "failed"].includes(r.entry.receiptState || "")
  )
  async function check(row: Row) {
    const id = row.entry.pendingOperation
    if (!channel || !id) throw new Error("缺少可查询的设备提交记录。")
    const state = await queueReceipt(channel, row.session, id, user, machine)
    if (
      live.current !== channel ||
      drafts.read(row.key).pendingOperation !== id
    )
      throw new Error("提交记录已变更。")
    drafts.update(row.key, { receiptState: state })
    changed()
    return state
  }
  const fingerprint = JSON.stringify(
    unresolved.map((r) => r.entry.pendingOperation)
  )
  const refresh = useRef(async () => {})
  refresh.current = async () => {
    for (const row of unresolved) await check(row)
  }
  useEffect(() => {
    if (!channel) return
    let active = true
    setError("")
    void refresh.current().catch((e) => {
      if (active) setError(String(e.message || e))
    })
    return () => {
      active = false
    }
  }, [channel, fingerprint])
  async function perform(fn: () => Promise<void>) {
    setBusy(true)
    setError("")
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  async function restore(row: Row) {
    const state = await check(row)
    if (state !== "failed" && state !== "not_found") {
      open(row.session)
      return
    }
    const d = drafts.read(row.key)
    if (d.text || d.files?.length || d.quotes?.length)
      throw new Error("当前会话已有草稿，请先处理后再恢复。")
    drafts.update(
      row.key,
      {
        text: d.pending || "",
        files: d.pendingFiles,
        quotes: d.pendingQuotes,
        pending: undefined,
        pendingOperation: undefined,
        pendingQuotes: undefined,
        pendingFiles: undefined,
        receiptState: undefined,
      },
      true
    )
    changed()
    open(row.session)
  }
  if (!rows.length) return null
  return (
    <div className="shrink-0 border-b border-border/60 px-4 text-xs text-muted-foreground sm:px-6">
      <details>
        <summary className="w-fit cursor-pointer py-2 font-medium">
          查看 {rows.length} 条提交记录
        </summary>
        <div className="max-h-[32vh] space-y-1 overflow-y-auto pb-2">
          {rows.map((row) => (
            <div
              key={row.key}
              className="flex flex-wrap items-baseline gap-x-2"
            >
              <span>发送消息</span>
              <span>{labels[row.entry.receiptState || "outcome_unknown"]}</span>
              <Button
                variant="link"
                size="sm"
                disabled={!channel || busy}
                onClick={() => open(row.session)}
              >
                打开会话
              </Button>
              <Button
                variant="link"
                size="sm"
                disabled={!channel || busy || !row.entry.pendingOperation}
                onClick={() => void perform(() => restore(row))}
              >
                恢复到草稿
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  drafts.settle(row.key, true)
                  changed()
                }}
              >
                关闭提示
              </Button>
            </div>
          ))}
        </div>
      </details>
      {!!unresolved.length && (
        <Button
          variant="link"
          size="sm"
          className="h-auto px-0 py-1 text-xs"
          disabled={!channel || busy}
          onClick={() => void perform(refresh.current)}
        >
          {busy ? "正在查看…" : "查看状态"}
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
