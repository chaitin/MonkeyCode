import { StatisticsBarChart } from "@/components/statistics-bar-chart"
import { SkeletonCard, StatSkeleton } from "@/components/statistics-skeleton"
import { StatisticsMetricCard } from "@/components/statistics-metric-card"
import { categoryColors, statsColor } from "@/components/statistics-palette"
import { MetricComparison } from "@/components/metric-comparison"
import { useState, type ReactNode } from "react"
import { StatisticsBlock } from "@/components/statistics-block"
import { StatisticsTimeRange } from "@/components/statistics-time-range"
import { useTranslation } from "react-i18next"
import {
  AiChat02Icon,
  Clock01Icon,
  DashboardSpeed01Icon,
  TaskDone01Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"

import { TaskOverviewCards } from "@/components/task-overview-cards"
import { ModelMessageDistributionCard } from "@/components/model-message-distribution-card"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { useStatistics } from "@/hooks/use-statistics"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  formatStatCount,
  formatChartCount,
  sessionOutcomes,
  type SessionOverview,
} from "@/lib/statistics"
import { cn } from "@/lib/utils"

const key = "pages.sessionReporting.taskAnalysis"
const colors = {
  complete: statsColor.volume,
  error: statsColor.failure,
  interrupted: statsColor.warning,
  max_turns: categoryColors[2],
  output_limit: statsColor.output,
  unknown: statsColor.unknown,
}
const shell =
  "min-w-0 gap-4 rounded-2xl bg-card py-5 shadow-none ring-1 ring-border"
const body = "min-w-0 flex-1"

function AnalysisCard({
  title,
  icon,
  qualifier,
  children,
  className,
}: {
  title: string
  icon: IconSvgElement
  qualifier?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <Card className={shell} role="region" aria-label={title}>
      <CardHeader className="flex min-h-7 flex-row items-center gap-2 px-5 py-0">
        <HugeiconsIcon
          icon={icon}
          className="shrink-0 text-muted-foreground"
          size={16}
          strokeWidth={1.75}
        />
        <CardTitle className="min-w-0 flex-1 font-mono text-sm font-medium uppercase tracking-wide text-muted-foreground">
          {title}
        </CardTitle>
        {qualifier && (
          <span className="ms-auto shrink-0 font-mono text-xs text-muted-foreground/70">
            {qualifier}
          </span>
        )}
      </CardHeader>
      <CardContent className={cn(body, "px-5", className)}>
        {children}
      </CardContent>
    </Card>
  )
}

export function TaskAnalysisPage({
  overviewOnly = false,
}: {
  overviewOnly?: boolean
}) {
  return overviewOnly ? <SessionOverviewCards /> : <SessionBlocks />
}
const sessionPath =
  "/api/admin/v1/statistics/session-reporting/sessions/overview?block="
const summaryGrid =
  "grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,3fr)]"
function SessionBlocks() {
  const [days, setDays] = useState(30)
  return (
    <section className="mx-auto flex w-full min-w-0 max-w-[1600px] flex-1 flex-col gap-5 px-4 py-5 sm:px-6">
      <header className="flex items-center justify-between gap-3">
        <h1 className="text-base font-semibold">会话概览</h1>
        <StatisticsTimeRange days={days} onChange={setDays} />
      </header>
      <StatisticsBlock<Omit<SessionOverview, "last_24h">>
        path={sessionPath + "activity"}
        label="会话活动"
        skeleton={
          <>
            <div className={summaryGrid}>
              <SkeletonCard label="累计会话" shape="metric" />
              <SkeletonCard label="累计消息" shape="metric" />
              <Card className="col-span-2 gap-3 p-4 lg:col-span-1">
                <div className="grid grid-cols-3 gap-3">
                  {["新建会话", "活跃会话", "新建消息"].map((label) => (
                    <StatSkeleton key={label} shape="metric" label={label} />
                  ))}
                </div>
              </Card>
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <SkeletonCard label="新建消息趋势" shape="chart" />
              <SkeletonCard label="会话趋势" shape="chart" />
            </div>
          </>
        }
      >
        {(data) => <TaskAnalysisContent days={days} overview={data} />}
      </StatisticsBlock>
      <StatisticsBlock<Pick<SessionOverview, "last_24h">>
        path={sessionPath + "messages"}
        label="消息分析"
        skeleton={
          <div className="grid gap-4 lg:grid-cols-2">
            {["消息耗时", "每会话消息数", "模型使用分布", "消息结果"].map(
              (label, i) => (
                <SkeletonCard
                  key={label}
                  label={label}
                  shape={i < 2 ? "metric" : "distribution"}
                />
              )
            )}
          </div>
        }
      >
        {(data) => <MessageAnalysis overview={data} />}
      </StatisticsBlock>
    </section>
  )
}
function SessionOverviewCards() {
  const { t } = useTranslation()
  const request = useStatistics<SessionOverview>(
    "/api/admin/v1/statistics/session-reporting/sessions/overview",
    0,
    { retryAction: false }
  )
  if (request.loading || request.data)
    return (
      <section className="flex min-w-0 flex-col gap-5">
        <TaskOverviewCards
          overview={request.data}
          loading={request.loading}
          modelUsage={null}
          overviewOnly
        />
      </section>
    )
  if (!request.data)
    return (
      <section
        className={cn(
          "flex flex-col items-center justify-center gap-3 text-center",
          "min-h-20"
        )}
        role="alert"
      >
        <p className="text-sm text-muted-foreground">
          {t(`${key}.loadFailed`)}
        </p>
        <Button variant="outline" onClick={request.reload}>
          {t("statistics.retry")}
        </Button>
      </section>
    )
  return null
}

function TaskAnalysisContent({
  overview,
  days,
}: {
  overview: Omit<SessionOverview, "last_24h">
  days: number
}) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const hourly = days === 1
  const periodLabel = hourly ? "近 24 小时" : "近 " + days + " 天"
  const prior = overview.previous_activity?.[days]
  const points = hourly ? overview.hours : overview.days.slice(-days)
  const trends = [
    {
      field: "messages",
      total: points.reduce((n, r) => n + r.messages, 0),
      label: t(key + ".newMessages"),
      color: statsColor.volume,
    },
    {
      field: "new_sessions",
      total: points.reduce((n, r) => n + r.new_sessions, 0),
      label: t("pages.realtimeStatus.metrics.newTasks"),
      color: statsColor.new,
    },
    {
      field: "active_sessions",
      total: hourly
        ? overview.active_sessions_24h
        : overview.active_by_range[days],
      label: t("pages.realtimeStatus.metrics.activeTasks"),
      color: statsColor.active,
    },
  ] as const
  const charts = [
    { title: "新建消息趋势", icon: AiChat02Icon, series: [trends[0]] },
    { title: "会话趋势", icon: TaskDone01Icon, series: trends.slice(1) },
  ]
  const compact = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const number = new Intl.NumberFormat(locale)
  return (
    <>
      <div className={summaryGrid}>
        <StatisticsMetricCard
          label="累计会话"
          icon={TaskDone01Icon}
          value={formatStatCount(overview.total_sessions, compact)}
          hint={number.format(overview.total_sessions)}
        />
        <StatisticsMetricCard
          label="累计消息"
          icon={AiChat02Icon}
          value={formatStatCount(overview.total_messages, compact)}
          hint={number.format(overview.total_messages)}
        />
        <Card
          role="region"
          aria-label={periodLabel + "会话指标"}
          className="col-span-2 min-w-0 justify-center px-1 py-4 lg:col-span-1"
        >
          <dl className="grid grid-cols-3">
            {[trends[1], trends[2], trends[0]].map(
              ({ field, label, total }) => (
                <div
                  key={field}
                  className="relative min-w-0 px-2 before:absolute before:start-0 before:top-1/2 before:h-8 before:-translate-y-1/2 before:border-s before:border-border first:before:hidden sm:px-4"
                >
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 [&>div]:ms-0 [&>div]:items-start">
                    <strong
                      className="text-xl font-semibold tabular-nums sm:text-2xl"
                      title={number.format(total)}
                    >
                      {formatStatCount(total, compact)}
                    </strong>
                    <MetricComparison
                      value={total}
                      prior={prior?.[field]}
                      days={days}
                      formatPrior={(n) => number.format(n)}
                    />
                  </dd>
                </div>
              )
            )}
          </dl>
        </Card>
      </div>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        {charts.map(({ title, icon, series }) => (
          <AnalysisCard
            key={title}
            title={title}
            icon={icon}
            qualifier={periodLabel}
          >
            <ul aria-label="图例" className="flex flex-wrap gap-x-5 gap-y-2">
              {series.map(({ field, label, color }) => (
                <li
                  key={field}
                  className="flex items-center gap-1.5 text-xs text-muted-foreground"
                >
                  <span
                    aria-hidden="true"
                    className="size-2 rounded-sm"
                    style={{ backgroundColor: color }}
                  />
                  {label}
                </li>
              ))}
            </ul>
            <StatisticsBarChart
              data={points}
              series={series.map((s) => ({
                key: s.field,
                label: s.label,
                color: s.color,
              }))}
              className="h-52"
              formatTick={(n) => formatStatCount(n, compact)}
            />
            <p className="text-xs text-muted-foreground">
              {hourly ? "按上海时间逐小时统计。" : "按上海自然日统计。"}
              {series.length > 1 && "活跃会话按整个时段去重。"}
            </p>
          </AnalysisCard>
        ))}
      </div>
    </>
  )
}
function MessageAnalysis({
  overview,
}: {
  overview: Pick<SessionOverview, "last_24h">
}) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const last24hMessageCounts = overview.last_24h.messages_per_session
  const last24hSummary = {
    ...overview.last_24h.outcomes,
    ...overview.last_24h.duration_seconds,
    total: overview.last_24h.messages,
  }
  const number = new Intl.NumberFormat(locale)
  const messageCount = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
  })
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  })
  const duration = (seconds: number) => {
    const rounded = Math.round(seconds)
    const minutes = Math.floor(rounded / 60)
    const rest = rounded % 60
    return minutes
      ? rest
        ? t(`${key}.minutesSeconds`, { minutes, seconds: rest })
        : t(`${key}.minutes`, { count: minutes })
      : t(`${key}.seconds`, { count: rest })
  }
  const metrics = [
    {
      name: "average",
      value:
        last24hSummary.average == null ? "—" : duration(last24hSummary.average),
      icon: Clock01Icon,
    },
    {
      name: "p10",
      value: last24hSummary.p10 == null ? "—" : duration(last24hSummary.p10),
      icon: Clock01Icon,
    },
    {
      name: "p90",
      value: last24hSummary.p90 == null ? "—" : duration(last24hSummary.p90),
      icon: DashboardSpeed01Icon,
    },
  ]

  const messageMetrics = [
    {
      name: "averageMessages",
      value:
        last24hMessageCounts.average == null
          ? "—"
          : messageCount.format(last24hMessageCounts.average),
      icon: AiChat02Icon,
    },
    {
      name: "p10Messages",
      value:
        last24hMessageCounts.p10 == null
          ? "—"
          : number.format(last24hMessageCounts.p10),
      icon: AiChat02Icon,
    },
    {
      name: "p90Messages",
      value:
        last24hMessageCounts.p90 == null
          ? "—"
          : number.format(last24hMessageCounts.p90),
      icon: AiChat02Icon,
    },
  ]

  return (
    <>
      <header className="flex items-baseline gap-2">
        <h2 className="text-base font-semibold">消息分析</h2>
        <span className="text-xs text-muted-foreground">近 24 小时</span>
      </header>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        {[metrics, messageMetrics].map((group, index) => (
          <AnalysisCard
            key={index}
            title={index === 0 ? "消息耗时" : "每会话消息数"}
            icon={index === 0 ? Clock01Icon : AiChat02Icon}
          >
            <dl className="grid grid-cols-3 gap-2">
              {group.map((m) => (
                <div key={m.name} className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t(key + "." + m.name)}
                  </dt>
                  <dd className="mt-2">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span
                            tabIndex={0}
                            className="rounded text-lg font-semibold tabular-nums"
                          />
                        }
                      >
                        {m.value}
                      </TooltipTrigger>
                      <TooltipContent>
                        {t(key + ".hints." + m.name)}
                      </TooltipContent>
                    </Tooltip>
                  </dd>
                </div>
              ))}
            </dl>
          </AnalysisCard>
        ))}
      </div>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <ModelMessageDistributionCard
          days={1}
          loading={false}
          distribution={{
            from: overview.last_24h.from,
            until: overview.last_24h.until,
            total_messages: overview.last_24h.messages,
            models: overview.last_24h.models,
          }}
        />
        <AnalysisCard
          title={t(key + ".conversationResults")}
          icon={TaskDone01Icon}
          qualifier={t("pages.realtimeStatus.period24h")}
        >
          {last24hSummary.total === 0 ? (
            <p className="py-5 text-center text-sm text-muted-foreground">
              近 24 小时暂无消息
            </p>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">
                共 {formatChartCount(last24hSummary.total)}{" "}
                条消息，按结束原因统计
              </p>
              <div
                data-slot="conversation-outcome-bar"
                role="group"
                aria-label={t(`${key}.conversationResults`)}
                className="flex h-3 w-full overflow-hidden rounded-full bg-muted"
              >
                {sessionOutcomes
                  .filter((outcome) => last24hSummary[outcome] > 0)
                  .map((outcome) => {
                    const count = last24hSummary[outcome]
                    const share = count / Math.max(1, last24hSummary.total)
                    const label = t(`${key}.resultDetail`, {
                      outcome: t(`${key}.outcomes.${outcome}`),
                      amount: formatChartCount(count),
                      percent: percent.format(share),
                    })
                    return (
                      <Tooltip key={outcome}>
                        <TooltipTrigger
                          render={
                            <span
                              tabIndex={0}
                              data-outcome={outcome}
                              data-count={count}
                              aria-label={label}
                              className="block h-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/50"
                              style={{
                                width: `${share * 100}%`,
                                backgroundColor: colors[outcome],
                                boxShadow: "inset -1px 0 var(--card)",
                              }}
                            />
                          }
                        />
                        <TooltipContent>{label}</TooltipContent>
                      </Tooltip>
                    )
                  })}
              </div>
            </>
          )}
          <div
            data-slot="conversation-outcome-legend"
            className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-foreground"
          >
            {sessionOutcomes.map((outcome) => (
              <span
                key={outcome}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap"
              >
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: colors[outcome] }}
                />
                {t(`${key}.outcomes.${outcome}`)}
              </span>
            ))}
          </div>
        </AnalysisCard>
      </div>
    </>
  )
}
