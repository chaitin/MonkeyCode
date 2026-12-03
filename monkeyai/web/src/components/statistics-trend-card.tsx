import { StatisticsBarChart } from "@/components/statistics-bar-chart"
import { StatSkeleton } from "@/components/statistics-skeleton"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

export type StatisticsTrendPoint = { date: string; count: number }

export function StatisticsTrendCard({
  icon,
  title,
  valueLabel = title,
  periodLabel,
  points,
  color,
  loading,
  formatValue,
}: {
  icon: IconSvgElement
  title: string
  valueLabel?: string
  periodLabel: string
  points?: StatisticsTrendPoint[]
  color: string
  loading: boolean
  formatValue?: (value: number) => string
}) {
  const { t } = useTranslation()
  return (
    <Card
      className="min-w-0 gap-2 bg-muted/40 p-2 shadow-none ring-1 ring-border/70"
      role="figure"
      aria-label={title}
    >
      <CardHeader className="flex min-h-7 flex-row items-center gap-3 px-3 py-0">
        <HugeiconsIcon
          className="shrink-0 text-muted-foreground"
          icon={icon}
          size={16}
          strokeWidth={1.75}
        />
        <CardTitle className="min-w-0 flex-1 font-mono text-sm font-medium uppercase tracking-wide text-muted-foreground">
          {title}
        </CardTitle>
        <span className="ms-auto shrink-0 font-mono text-xs text-muted-foreground/70">
          {periodLabel}
        </span>
      </CardHeader>
      <CardContent
        className="rounded-xl border border-border/60 bg-card p-4"
        aria-busy={loading}
      >
        {loading ? (
          <StatSkeleton shape="chart" label={t("statistics.loading")} />
        ) : points ? (
          <StatisticsBarChart
            data={points}
            series={[{ key: "count", label: valueLabel, color }]}
            compact
            className="h-32"
            formatValue={formatValue}
          />
        ) : (
          <div className="flex h-32 items-center justify-center text-2xl text-muted-foreground">
            —
          </div>
        )}
      </CardContent>
    </Card>
  )
}
