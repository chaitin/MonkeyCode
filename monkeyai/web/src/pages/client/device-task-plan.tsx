import { useId, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowDown01Icon, Tick02Icon } from "@hugeicons/core-free-icons"
import type { PlanStep } from "@/lib/device-workspace"
import "./device-task-plan.css"

const statusLabel = {
  pending: "待开始",
  in_progress: "进行中",
  completed: "已完成",
}

export function DeviceTaskPlan({
  plan,
  running,
  activity,
}: {
  plan: PlanStep[]
  running: boolean
  activity?: string
}) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const done = plan.filter((step) => step.status === "completed").length
  const complete = !activity && !running && done === plan.length
  const live = running && !activity
  const label =
    activity ??
    (live
      ? plan.find((step) => step.status === "in_progress")?.content ||
        "任务执行中"
      : complete
        ? "计划已完成"
        : "任务计划")
  return (
    <div className="dc-plan" data-complete={complete || undefined}>
      <button
        type="button"
        className="dc-plan-trigger"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(!open)}
      >
        {!live &&
          (complete ? (
            <HugeiconsIcon icon={Tick02Icon} size={13} aria-hidden="true" />
          ) : (
            <span className="dc-plan-dot" />
          ))}
        <span className="dc-plan-label" title={label} role="status">
          {label}
        </span>
        <span className="dc-plan-count">
          {done}/{plan.length} 步骤
        </span>
        <HugeiconsIcon
          className="dc-plan-chevron"
          icon={ArrowDown01Icon}
          size={12}
          aria-hidden="true"
        />
      </button>
      <div id={listId} hidden={!open}>
        {open && (
          <ol className="dc-plan-steps" aria-label="计划步骤">
            {plan.map((step, index) => (
              <li key={index} data-status={step.status}>
                <span className="dc-plan-marker" aria-hidden="true">
                  {step.status === "completed" ? (
                    <HugeiconsIcon icon={Tick02Icon} size={12} />
                  ) : (
                    <span
                      className={
                        step.status === "in_progress" && live
                          ? "dc-plan-running"
                          : "dc-plan-dot"
                      }
                    />
                  )}
                </span>
                <span>
                  <span className="sr-only">{statusLabel[step.status]}：</span>
                  {step.content}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  )
}
