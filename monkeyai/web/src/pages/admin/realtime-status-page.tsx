import {
  StatSkeleton,
  SkeletonCard,
  MetricSkeletons,
} from "@/components/statistics-skeleton"
import { statsColor } from "@/components/statistics-palette"
import {
  Activity01Icon,
  AiChat02Icon,
  Clock01Icon,
  DashboardSpeed01Icon,
  TaskDone01Icon,
  TokenCircleIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { Card } from "@/components/ui/card"
import { StatisticsMetricCard } from "@/components/statistics-metric-card"
import { StatisticsTrendCard as TrendCard } from "@/components/statistics-trend-card"
import { StatisticsTimeRange } from "@/components/statistics-time-range"
import { StatisticsBlock } from "@/components/statistics-block"
import { ModelMessageDistributionCard } from "@/components/model-message-distribution-card"
import { useState } from "react"
import { ModelUsagePanel } from "@/components/model-usage-panel"
import { StatisticsPeriodComparison as MetricComparison } from "@/components/statistics-period-comparison"
import { useStatistics } from "@/hooks/use-statistics"
import { formatStatCount, type ModelOverview } from "@/lib/statistics"
import { cn } from "@/lib/utils"

const metricColors = {
  good: "text-[var(--success)]",
  warning: "text-[var(--warning)]",
  bad: "text-[var(--destructive)]",
}

function rateColor(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return undefined
  if (value > 90) return metricColors.good
  if (value > 70) return metricColors.warning
  return metricColors.bad
}

function durationColor(
  value: number | null | undefined,
  goodThroughMs: number,
  warningThroughMs: number
) {
  if (value == null || !Number.isFinite(value)) return undefined
  if (value <= goodThroughMs) return metricColors.good
  if (value <= warningThroughMs) return metricColors.warning
  return metricColors.bad
}

function ModelHealth({
  quality,
  loading,
}: {
  quality?: ModelOverview["last_30m"]
  loading: boolean
}) {
  const { t, i18n } = useTranslation()
  const q = quality
  const number = new Intl.NumberFormat(i18n.resolvedLanguage, {
    maximumFractionDigits: 1,
  })
  const percent = (v: number | null) =>
    v == null ? "未采集" : number.format(v) + "%"
  const seconds = (v: number | null) =>
    v == null
      ? "未采集"
      : t("pages.realtimeStatus.units.seconds", {
          count: number.format(v / 1000),
        })
  const groups = q
    ? [
        {
          title: "调用表现",
          icon: TaskDone01Icon,
          items: [
            {
              label: "调用成功率",
              value: percent(q.model_success_rate),
              color: rateColor(q.model_success_rate),
            },
            { label: "缓存命中率", value: percent(q.cache_hit_rate) },
          ],
        },
        {
          title: "响应速度",
          icon: Clock01Icon,
          items: [
            {
              label: "平均首字时间",
              value: seconds(q.avg_first_token_time),
              color: durationColor(q.avg_first_token_time, 3000, 6000),
            },
            {
              label: "平均响应时间",
              value: seconds(q.avg_response_time),
              color: durationColor(q.avg_response_time, 10000, 30000),
            },
          ],
        },
        {
          title: "吞吐量",
          icon: DashboardSpeed01Icon,
          items: [
            {
              label: "Token / 分钟",
              value: formatStatCount(q.tpm, number),
              hint: "TPM：每分钟处理的 Token 数",
            },
            {
              label: "调用 / 分钟",
              value: formatStatCount(q.rpm, number),
              hint: "RPM：每分钟完成的调用数",
            },
          ],
        },
      ]
    : []
  return (
    <section className="space-y-3" aria-label="模型运行质量">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold">
            {t("pages.realtimeStatus.sections.modelHealth")}
          </h2>
          <span className="text-xs text-muted-foreground">近 30 分钟</span>
        </div>
      </header>
      <Card className="gap-0 rounded-2xl bg-card p-0 shadow-none ring-1 ring-border">
        {loading ? (
          <div className="p-6 text-center">
            <StatSkeleton shape="rows" />
          </div>
        ) : !q || q.rpm === 0 ? (
          <p role="status" className="p-6 text-sm text-muted-foreground">
            {q ? "近 30 分钟暂无已完成的模型调用" : "运行质量数据暂不可用"}
          </p>
        ) : (
          <div className="grid divide-y divide-border md:grid-cols-3 md:divide-x md:divide-y-0">
            {groups.map(({ title, icon, items }) => (
              <div key={title} className="min-w-0 space-y-4 p-5">
                <h3 className="flex items-center gap-2 text-sm font-medium">
                  <HugeiconsIcon
                    icon={icon}
                    size={16}
                    className="text-muted-foreground"
                  />
                  {title}
                </h3>
                <dl className="space-y-2">
                  {items.map((item, i) => (
                    <div
                      key={item.label}
                      className="flex flex-wrap items-baseline justify-between gap-2"
                      title={"hint" in item ? item.hint : undefined}
                    >
                      <dt className="text-sm text-muted-foreground">
                        {item.label}
                      </dt>
                      <dd
                        className={cn(
                          "tabular-nums",
                          i === 0
                            ? "text-2xl font-semibold"
                            : "text-base font-medium",
                          "color" in item ? item.color : undefined
                        )}
                      >
                        {item.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        )}
      </Card>
    </section>
  )
}

const METRICS = [
  { key: "model_calls", labelKey: "modelCalls", icon: Activity01Icon },
  { key: "input_tokens", labelKey: "inputTokens", icon: TokenCircleIcon },
  { key: "output_tokens", labelKey: "outputTokens", icon: AiChat02Icon },
] as const satisfies readonly {
  key: keyof ModelOverview["last_24h"]
  labelKey: string
  icon: IconSvgElement
}[]

export function RealtimeStatusPage({
  overviewOnly = false,
}: {
  overviewOnly?: boolean
}) {
  return overviewOnly ? <ModelOverviewCards /> : <ModelPageBlocks />
}
const modelPath = "/api/admin/v1/statistics/models/overview?block="
function ModelPageBlocks() {
  const [days, setDays] = useState(30)
  return (
    <section className="mx-auto flex w-full min-w-0 max-w-[1600px] flex-col gap-6 px-4 py-5 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-base font-semibold">历史用量</h1>
        <StatisticsTimeRange days={days} onChange={setDays} />
      </header>
      <StatisticsBlock<Pick<ModelOverview, "hours" | "days" | "previous_usage">>
        path={modelPath + "usage"}
        label="历史用量"
        skeleton={
          <div className="space-y-4">
            <MetricSkeletons
              columns="grid-cols-2 lg:grid-cols-4"
              labels={[
                "模型调用次数",
                "输入 Token",
                "输出 Token",
                "积分消耗量",
              ]}
            />
            <div className="grid gap-4 lg:grid-cols-2">
              {[
                "模型调用趋势",
                "积分消耗趋势",
                "输入 Token 趋势",
                "输出 Token 趋势",
              ].map((label) => (
                <SkeletonCard key={label} shape="chart" label={label} />
              ))}
            </div>
          </div>
        }
      >
        {(data) => <ModelUsagePanel model={data} days={days} />}
      </StatisticsBlock>
      <StatisticsBlock<Pick<ModelOverview, "message_distributions">>
        path={modelPath + "distribution"}
        label="模型使用分布"
        skeleton={<SkeletonCard shape="distribution" label="模型使用分布" />}
      >
        {(data) => (
          <ModelMessageDistributionCard
            days={days}
            distribution={data.message_distributions[days]}
            loading={false}
          />
        )}
      </StatisticsBlock>
      <StatisticsBlock<Pick<ModelOverview, "last_30m">>
        path={modelPath + "quality"}
        label="模型运行质量"
      >
        {(data) => <ModelHealth quality={data.last_30m} loading={false} />}
      </StatisticsBlock>
    </section>
  )
}
function ModelOverviewCards() {
  const { i18n, t } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const tokenFormatter = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
  })
  const formatTrendAmount = (value: number) =>
    formatStatCount(value, tokenFormatter)
  const modelRequest = useStatistics<ModelOverview>(
    "/api/admin/v1/statistics/models/overview",
    0,
    { retryAction: false }
  )
  const model = modelRequest.data
  const summary = model?.last_24h
  const modelDays =
    model?.days?.length === 90 &&
    model.days.every(
      (day) =>
        typeof day.date === "string" &&
        Number.isFinite(day.model_calls) &&
        Number.isFinite(day.input_tokens) &&
        Number.isFinite(day.output_tokens) &&
        typeof day.credits === "string" &&
        day.credits.trim() !== "" &&
        Number.isFinite(Number(day.credits))
    )
      ? model.days
      : undefined
  const modelInputTrend = modelDays?.map((day) => ({
    date: day.date,
    count: day.input_tokens,
  }))
  const modelOutputTrend = modelDays?.map((day) => ({
    date: day.date,
    count: day.output_tokens,
  }))
  const renderMetric = (metric: (typeof METRICS)[number]) => {
    return (
      <StatisticsMetricCard
        key={metric.key}
        icon={metric.icon}
        label={t("pages.realtimeStatus.metrics." + metric.labelKey)}
        value={
          summary?.[metric.key] == null
            ? "—"
            : formatTrendAmount(summary[metric.key])
        }
        loading={modelRequest.loading}
        period={t("pages.realtimeStatus.period24h")}
        comparison={
          <MetricComparison
            current={summary?.[metric.key]}
            previous={model?.previous_24h?.[metric.key]}
          />
        }
      />
    )
  }

  return (
    <section className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-5">
        <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {METRICS.map(renderMetric)}
        </div>
        <div className="flex flex-col gap-2">
          <div className="grid gap-5 lg:grid-cols-2">
            <TrendCard
              icon={TokenCircleIcon}
              title={t("pages.realtimeStatus.metrics.inputTokens")}
              periodLabel={t("pages.realtimeStatus.period90d")}
              points={modelInputTrend}
              loading={modelRequest.loading}
              formatValue={formatTrendAmount}
              color={statsColor.input}
            />
            <TrendCard
              icon={AiChat02Icon}
              title={t("pages.realtimeStatus.metrics.outputTokens")}
              periodLabel={t("pages.realtimeStatus.period90d")}
              points={modelOutputTrend}
              loading={modelRequest.loading}
              formatValue={formatTrendAmount}
              color={statsColor.output}
            />
          </div>
        </div>
      </div>
    </section>
  )
}
