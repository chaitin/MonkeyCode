import { Card } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

type Shape = "metric" | "chart" | "rows" | "distribution" | "ring"
export function StatSkeleton({
  shape = "rows",
  label = "正在加载统计",
  className,
}: {
  shape?: Shape
  label?: string
  className?: string
}) {
  return (
    <div
      role="status"
      aria-label={label}
      className={cn(
        "w-full min-w-0 motion-safe:animate-pulse [&_[data-slot=skeleton]]:animate-none",
        className
      )}
    >
      <div aria-hidden="true">
        {shape === "metric" ? (
          <div className="flex min-h-10 items-center justify-between gap-3">
            <Skeleton className="h-7 w-20" />
            <Skeleton className="h-4 w-12" />
          </div>
        ) : shape === "chart" ? (
          <div className="flex h-44 items-end gap-1.5 border-b pb-1">
            {[
              30, 45, 38, 65, 50, 74, 62, 80, 55, 69, 86, 64, 73, 91, 67, 78,
            ].map((h, i) => (
              <Skeleton
                key={i}
                className="flex-1 rounded-b-none"
                style={{ height: h + "%" }}
              />
            ))}
          </div>
        ) : shape === "distribution" ? (
          <div className="space-y-4 py-3">
            <Skeleton className="h-3 w-1/3" />
            <Skeleton className="h-3 w-full rounded-full" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        ) : shape === "ring" ? (
          <div className="mx-auto size-28 rounded-full border-[14px] border-muted" />
        ) : (
          <div className="space-y-4 py-2">
            {[60, 46, 55, 40].map((w) => (
              <div key={w} className="flex justify-between gap-4">
                <Skeleton className="h-3" style={{ width: w + "%" }} />
                <Skeleton className="h-3 w-12" />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
export function SkeletonCard({
  shape,
  label,
}: {
  shape: Shape
  label: string
}) {
  return (
    <Card className="min-w-0 gap-4 p-5">
      <span className="text-sm font-medium text-muted-foreground">{label}</span>
      <StatSkeleton shape={shape} label={"正在加载" + label} />
    </Card>
  )
}
export function MetricSkeletons({
  labels,
  columns,
}: {
  labels: string[]
  columns: string
}) {
  return (
    <div className={cn("grid gap-3", columns)}>
      {labels.map((label) => (
        <SkeletonCard key={label} shape="metric" label={label} />
      ))}
    </div>
  )
}
