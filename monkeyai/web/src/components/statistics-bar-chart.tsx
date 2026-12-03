import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts"
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart"
import { statBarShape } from "@/components/statistics-palette"
import { cn } from "@/lib/utils"
import {formatChartCount} from "@/lib/statistics"

type Series = { key: string; label: string; color: string }
type Props = {
  data: Record<string, string | number>[]
  series: Series[]
  dateKey?: string
  className: string
  compact?: boolean
  rightAxis?: { key: string; factor: number; max: number }
  allowDecimals?: boolean
  formatTick?: (n: number) => string
  formatValue?: (n: number) => string
}

export function StatisticsBarChart({
  data,
  series,
  dateKey = "date",
  className,
  compact = false,
  rightAxis,
  allowDecimals = false,
  formatTick = formatChartCount,
  formatValue = formatTick,
}: Props) {
  const config = Object.fromEntries(
    series.map((s) => [s.key, { label: s.label, color: s.color }])
  )
  return (
    <ChartContainer
      className={cn("aspect-auto w-full", className)}
      config={config}
    >
      <BarChart
        accessibilityLayer
        data={data}
        barGap={1}
        margin={{ left: 0, right: 8, top: 8, bottom: 0 }}
      >
        {!compact && <CartesianGrid vertical={false} strokeDasharray="3 5" />}
        <XAxis
          dataKey={dateKey}
          hide={compact}
          tickLine={false}
          axisLine={false}
          minTickGap={24}
          tickFormatter={(v) => String(v).slice(String(v).length > 10 ? 11 : 5)}
        />
        <YAxis
          hide={compact}
          tickCount={3}
          ticks={rightAxis ? [0, rightAxis.max / 2, rightAxis.max] : undefined}
          width={48}
          allowDecimals={allowDecimals}
          tickLine={false}
          axisLine={false}
          tickFormatter={formatTick}
          domain={
            compact
              ? ([min, max]: readonly [number, number]) =>
                  min === 0 && max === 0
                    ? [0, 1]
                    : [Math.min(0, min), Math.max(0, max)]
              : rightAxis
                ? [0, rightAxis.max]
                : undefined
          }
        />
        <ChartTooltip
          cursor={compact ? false : undefined}
          content={
            <ChartTooltipContent
              hideIndicator={series.length === 1 || !!rightAxis}
              valueFormatter={(v) => formatValue(Number(v))}
            />
          }
        />
        {rightAxis && (
          <YAxis
            yAxisId="right"
            hide={compact}
            ticks={[0, rightAxis.max / (2 * rightAxis.factor), rightAxis.max / rightAxis.factor]}
            domain={[0, rightAxis.max / rightAxis.factor]}
            orientation="right"
            width={46}
            allowDecimals={allowDecimals}
            tickLine={false}
            axisLine={false}
            tickFormatter={formatTick}
          />
        )}
        {series.map((s) => (
          <Bar
            key={s.key}
            yAxisId={s.key === rightAxis?.key ? "right" : 0}
            dataKey={s.key}
            fill={s.color}
            {...statBarShape}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    </ChartContainer>
  )
}
