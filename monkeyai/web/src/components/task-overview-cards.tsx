import { statsColor } from "@/components/statistics-palette"
import { StatisticsMetricCard } from "@/components/statistics-metric-card"
import {
  AiChat02Icon,
  Task01Icon,
  TaskAdd01Icon,
  TaskDaily01Icon,
} from "@hugeicons/core-free-icons"
import { useTranslation } from "react-i18next"
import type { ReactNode } from "react"

import { StatisticsTrendCard } from "@/components/statistics-trend-card"
import type { SessionOverview } from "@/lib/statistics"

export function TaskOverviewCards({
  overview,
  modelUsage,
  overviewOnly = false,
  loading = false,
}: {
  overviewOnly?: boolean
  modelUsage: ReactNode
  overview?: SessionOverview
  loading?: boolean
}) {
  const { t, i18n } = useTranslation()
  const number = new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language)
  const period24h = t("pages.realtimeStatus.period24h")
  const key = "pages.sessionReporting.taskAnalysis"
  const metrics = [
    {
      key: "total_tasks",
      label: t("pages.realtimeStatus.metrics.totalTasks"),
      value: overview?.total_sessions,
      icon: Task01Icon,
    },
    {
      key: "new_tasks_24h",
      label: t("pages.realtimeStatus.metrics.newTasks"),
      value: overview?.new_sessions_24h,
      icon: TaskAdd01Icon,
      qualifier: period24h,
    },
    {
      key: "active_tasks_24h",
      label: t("pages.realtimeStatus.metrics.activeTasks"),
      value: overview?.active_sessions_24h,
      icon: TaskDaily01Icon,
      qualifier: period24h,
    },
    {
      key: "total_conversations",
      label: t(`${key}.totalConversations`),
      value: overview?.total_messages,
      icon: AiChat02Icon,
    },
    {
      key: "conversations_24h",
      label: t(`${key}.newMessages`),
      value: overview?.last_24h.messages,
      icon: AiChat02Icon,
      qualifier: period24h,
    },
  ]

  const metricCards = metrics.map((metric) => (
    <StatisticsMetricCard
      key={metric.key}
      label={metric.label}
      value={metric.value === undefined ? "—" : number.format(metric.value)}
      icon={metric.icon}
      period={metric.qualifier}
      loading={loading}
    />
  ))

  return (
    <>
      <div className="grid gap-5 lg:grid-cols-3">{metricCards.slice(0, 3)}</div>
      <div className="grid gap-5 lg:grid-cols-2">
        <StatisticsTrendCard
          icon={TaskAdd01Icon}
          title={t("pages.realtimeStatus.metrics.newTasks")}
          periodLabel={t("pages.realtimeStatus.period90d")}
          points={overview?.days.map((day) => ({
            date: day.date,
            count: day.new_sessions,
          }))}
          loading={loading}
          color={statsColor.new}
        />
        <StatisticsTrendCard
          icon={TaskDaily01Icon}
          title={t("pages.realtimeStatus.metrics.activeTasks")}
          periodLabel={t("pages.realtimeStatus.period90d")}
          points={overview?.days.map((day) => ({
            date: day.date,
            count: day.active_sessions,
          }))}
          loading={loading}
          color={statsColor.active}
        />
      </div>
      <div className="grid gap-5 lg:grid-cols-2">{metricCards.slice(3)}</div>
      {!overviewOnly && (
        <div className="grid min-w-0 gap-5 lg:grid-cols-2">
          <StatisticsTrendCard
            icon={AiChat02Icon}
            title={t(`${key}.conversationCount`)}
            periodLabel={t("pages.realtimeStatus.period90d")}
            points={overview?.days.map((day) => ({
              date: day.date,
              count: day.messages,
            }))}
            loading={loading}
            color={statsColor.volume}
          />
          {modelUsage}
        </div>
      )}
    </>
  )
}
