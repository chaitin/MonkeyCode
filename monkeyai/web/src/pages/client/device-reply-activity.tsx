import { useEffect, useMemo, useReducer } from "react"
import type { Message } from "@/lib/device-workspace"
import { inputStageLabels, type InputStage } from "@/lib/device-composer-state"

function duration(ms: number) {
  const total = Math.max(1, Math.round(ms / 1000)),
    hours = Math.floor(total / 3600),
    minutes = Math.floor(total / 60) % 60,
    seconds = total % 60
  if (hours) return hours + "小时" + (minutes ? minutes + "分钟" : "")
  return (minutes ? minutes + "分钟" : "") + (seconds ? seconds + "秒" : "")
}

export function DeviceReplyActivity({
  label,
  last,
  awaiting,
  detail,
  stage,
}: {
  label: string
  last?: Message
  awaiting?: "permission" | "question"
  detail?: string
  stage?: InputStage
}) {
  const message =
    !stage && last?.role === "assistant" && last.endedAt === undefined ? last : undefined
  const busy =
    message?.parts.some(
      (p) =>
        p.type === "tool_call" &&
        (p.status === "pending" || p.status === "in_progress")
    ) ?? false
  const at = message?.at,
    id = message?.id
  // 设备时间只与设备起点相减；快照到达后的增量用本机时钟。
  const seen = useMemo(() => ({ at, id, local: performance.now() }), [at, id])
  const quiet = useMemo(
    () => ({ seen, busy, awaiting, stage, local: performance.now() }),
    [seen, busy, awaiting, stage]
  )
  const [, tick] = useReducer((n) => n + 1, 0)
  useEffect(() => {
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [])
  const now = performance.now(),
    stalled = !stage && !awaiting && !busy && now - quiet.local >= 20000
  const verb = stage ? inputStageLabels[stage] : awaiting === "permission" ? "等待你的授权" : awaiting === "question" ? "等待你的回答" : stalled ? "等待模型响应…" : label
  const elapsed =
    at !== undefined && message?.startedAt !== undefined
      ? duration(
          Math.max(0, at - message.startedAt) + Math.max(0, now - seen.local)
        )
      : undefined
  return (
    <div
      className={detail ? "dc-activity dc-activity-with-detail" : "dc-activity"}
      data-stalled={stalled || undefined}
      data-paused={awaiting ? "" : undefined}
      role="status"
      aria-live="off"
    >
      <span className="dc-activity-glyph" aria-hidden="true">
        {[0, 1, 2, 7, -1, 3, 6, 5, 4].map((step, i) => (
          <i
            key={i}
            style={
              step < 0
                ? { animation: "none", opacity: 0.07 }
                : { animationDelay: step * 108 + "ms" }
            }
          />
        ))}
      </span>
      <span className="dc-activity-status">
        <span className="dc-activity-verb" title={verb} aria-live="polite">
          {verb}
        </span>
        {elapsed && <span className="dc-activity-time">{elapsed}</span>}
      </span>
      {detail && <p className="dc-activity-detail">{detail}</p>}
    </div>
  )
}
