import { StatisticsBarChart } from "@/components/statistics-bar-chart"
import { statsColor } from "@/components/statistics-palette"
import { StatisticsMetricCard } from "@/components/statistics-metric-card"
import {
  Activity01Icon,
  Coins01Icon,
  TokenCircleIcon,
  AiChat02Icon,
} from "@hugeicons/core-free-icons"
import { useTranslation } from "react-i18next"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

import { MetricComparison } from "@/components/metric-comparison"

import { formatStatCount, type ModelOverview } from "@/lib/statistics"

const modelColors = {
  credits: statsColor.credits,
  model_calls: statsColor.volume,
  input_tokens: statsColor.input,
  output_tokens: statsColor.output,
}
const modelIcons = {
  model_calls: Activity01Icon,
  credits: Coins01Icon,
  input_tokens: TokenCircleIcon,
  output_tokens: AiChat02Icon,
}
const metrics = [
  ["model_calls", "modelCalls"],
  ["input_tokens", "inputTokens"],
  ["output_tokens", "outputTokens"],
  ["credits", "modelConsumption"],
] as const
const charts = [
  ["model_calls", "模型调用趋势"],
  ["credits", "积分消耗趋势"],
  ["input_tokens", "输入 Token 趋势"],
  ["output_tokens", "输出 Token 趋势"],
] as const
const surface =
  "min-w-0 gap-4 rounded-2xl bg-card py-5 text-card-foreground shadow-none ring-1 ring-border"
export function ModelUsagePanel({
  model,
  days,
}: {
  model: Pick<ModelOverview, "hours" | "days" | "previous_usage">
  days: number
}) {
  const { t, i18n } = useTranslation()

  const hourly = days === 1
  const points = hourly ? model.hours : model.days.slice(-days)
  const prior = model.previous_usage?.[days]
  const locale = i18n.resolvedLanguage ?? i18n.language
  const compact = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const formatCount = (value: number) => formatStatCount(value, compact)
  const totals = {
    model_calls: 0,
    input_tokens: 0,
    output_tokens: 0,
    credits: 0,
  }
  for (const row of points) {
    for (const [k] of metrics) totals[k] += Number(row[k])
  }
  const labels = metrics.map(([k, id]) => ({
    k,
    label: t("pages.realtimeStatus.metrics." + id),
  }))
  const config = Object.fromEntries(
    labels.map(({ k, label }) => [
      k,
      {
        label,
        color: modelColors[k],
      },
    ])
  )
  const chartData = points.map((r) => ({ ...r, credits: Number(r.credits) }))
  return (
    <section aria-label="历史用量" className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {labels.map(({ k, label }) => (
          <StatisticsMetricCard
            key={k}
            icon={modelIcons[k]}
            label={label}
            value={formatCount(totals[k])}
            hint={totals[k].toLocaleString(locale)}
            comparison={
              <MetricComparison
                value={totals[k]}
                prior={prior?.[k] == null ? null : Number(prior[k])}
                days={days}
                formatPrior={formatCount}
              />
            }
          />
        ))}
      </div>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        {charts.map(([k, title]) => {
          return (
            <Card key={k} className={surface} role="region" aria-label={title}>
              <CardHeader>
                <CardTitle>{title}</CardTitle>
              </CardHeader>
              <CardContent>
                <StatisticsBarChart
                  data={chartData}
                  series={[
                    { key: k, label: config[k].label, color: modelColors[k] },
                  ]}
                  className="h-52"
                  allowDecimals={k === "credits"}
                  formatTick={formatCount}
                  formatValue={formatCount}
                />
              </CardContent>
            </Card>
          )
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        {hourly
          ? "滚动近 24 小时，按上海时间逐小时统计。"
          : "按上海自然日统计，含今日。"}
      </p>
    </section>
  )
}
