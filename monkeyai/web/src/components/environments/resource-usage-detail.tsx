import { DotIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import type { ReactNode } from "react"
import { percent } from "@/lib/resource-usage"

export function ResourceUsageDetail({
  children,
  value,
}: {
  children: ReactNode
  value?: number
}) {
  const label = percent(value)
  const color =
    value === undefined || label === "—"
      ? "text-muted-foreground"
      : value > 80
        ? "text-destructive"
        : value > 50
          ? "text-orange-600 dark:text-orange-400"
          : undefined
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-1">
      <span className="text-muted-foreground">{children}</span>
      <HugeiconsIcon
        icon={DotIcon}
        className="size-4 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
      <span className={color}>{label}</span>
    </span>
  )
}
