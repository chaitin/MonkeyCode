import { useId, useImperativeHandle, useState, type Ref } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowDown01Icon, HierarchySquare02Icon, Robot01Icon, TerminalIcon, Tick02Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { PlanStep } from "@/lib/device-workspace"
import type { backgroundActivity } from "@/lib/device-composer-state"
import "./device-task-plan.css"

const statusLabel = {
  pending: "待开始",
  in_progress: "进行中",
  completed: "已完成",
}

export function DeviceBackgroundMenu({ activity, ref }: {
  activity: NonNullable<ReturnType<typeof backgroundActivity>>
  ref: Ref<{ open(): void }>
}) {
  const [open, setOpen] = useState(false)
  useImperativeHandle(ref, () => ({ open: () => setOpen(true) }), [])
  const count = activity.tasks?.length
  const title = count ? "子任务，" + count + " 个运行中" : "子任务"
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button type="button" variant="ghost" size="sm" className="ml-auto gap-1.5" aria-label={title} title={title} />}>
        <HugeiconsIcon icon={HierarchySquare02Icon} size={16} aria-hidden="true" />
        <span>子任务</span>
        {count !== undefined && <span className="dc-background-count" aria-hidden="true">{count}</span>}
      </PopoverTrigger>
      <PopoverContent align="end" className="dc-background-menu" aria-label="子任务">
        {activity.tasks ? (["agent", "process"] as const).map(type => {
          const tasks = activity.tasks.filter(task => task.type === type)
          const group = type === "agent" ? "子代理" : "后台命令"
          return tasks.length > 0 && <section key={type} aria-label={group}>
            <h3>{group}</h3>
            <ul>{tasks.map(task => <li key={task.id}>
              <HugeiconsIcon icon={type === "agent" ? Robot01Icon : TerminalIcon} size={14} aria-hidden="true" />
              <span title={task.subject}>{task.subject || group}</span>
            </li>)}</ul>
          </section>
        }) : <p className="p-3 text-sm text-muted-foreground" role="status">正在同步任务详情…</p>}
      </PopoverContent>
    </Popover>
  )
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
