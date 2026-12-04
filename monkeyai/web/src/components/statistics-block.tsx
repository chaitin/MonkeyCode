import { SkeletonCard } from "@/components/statistics-skeleton"
import type { ReactNode } from "react"
import { TableLoadError } from "@/components/table-load-error"
import { useStatistics } from "@/hooks/use-statistics"

export function BlockStatus({
  label,
  error,
  reload,
  skeleton,
}: {
  label: string
  error?: string
  reload: () => void
  skeleton?: ReactNode
}) {
  return !error ? (
    (skeleton ?? <SkeletonCard label={label} shape="rows" />)
  ) : (
    <div
      aria-label={label}
      className="grid min-h-24 place-items-center rounded-2xl border border-border/50 px-4 text-sm text-muted-foreground"
    >
      <TableLoadError error={label + "：" + error} onRetry={reload} />
    </div>
  )
}
export function StatisticsBlock<T>({
  path,
  label,
  children,
  skeleton,
}: {
  path: string
  label: string
  children: (data: T) => ReactNode
  skeleton?: ReactNode
}) {
  const request = useStatistics<T>(path, 0, { retryAction: false })
  return request.data ? (
    <>{children(request.data)}</>
  ) : (
    <BlockStatus label={label} skeleton={skeleton} {...request} />
  )
}
