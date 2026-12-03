import { StatisticsBarChart } from "@/components/statistics-bar-chart"
import { StatSkeleton } from "@/components/statistics-skeleton"
import { statsColor } from "@/components/statistics-palette"
import { RollingCount } from "@/components/rolling-count"
import { StatisticsMetricCard } from "@/components/statistics-metric-card"
import {
  UserMultiple02Icon,
  ArrowRight01Icon,
  UserGroupIcon,
  Task01Icon,
  AiChat02Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { useState } from "react"
import { Link } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { StatisticsTimeRange } from "@/components/statistics-time-range"
import { MetricComparison } from "@/components/metric-comparison"
import { TableLoadError } from "@/components/table-load-error"
import { useStatistics } from "@/hooks/use-statistics"
import { CONSOLE_ROUTES } from "@/lib/routes"
import {
  formatStatCount,
  type MemberOverview,
  type SessionOverview,
  type ModelOverview,
} from "@/lib/statistics"

const overviewIcons: Record<string, IconSvgElement> = {
  活跃用户: UserGroupIcon,
  活跃会话: Task01Icon,
  消息数: AiChat02Icon,
}
type Series = {
  key: string
  label: string
  color: string
  value?: number
}
type Point = { date: string; [key: string]: string | number }
function tokenAxes(rows: Point[]) {
  let inputPeak = 0
  let outputPeak = 0
  for (const row of rows) {
    const input = Number(row.input_tokens),
      output = Number(row.output_tokens)
    inputPeak = Math.max(inputPeak, input)
    outputPeak = Math.max(outputPeak, output)
  }
  // Keep smaller output trends readable without stretching both peaks to full height.
  const limit = outputPeak > 0 ? inputPeak / outputPeak / 3 : 1
  const factor = [50, 20, 10, 5, 2].find((n) => n <= limit) ?? 1
  const step = Math.max(1, Math.max(inputPeak / factor, outputPeak) / 4)
  const base = 10 ** Math.floor(Math.log10(step))
  const rightStep = Math.ceil(step / base) * base
  return { key: "output_tokens", factor, max: 4 * rightStep * factor }
}
function TrendGroup({
  title,
  to,
  rows,
  series,
  lead,
  error,
  reload,
}: {
  title: string
  to: string
  rows?: Point[]
  series: Series[]
  lead?: React.ReactNode
  error?: string
  reload: () => void
}) {
  const { i18n } = useTranslation()
  const number = new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 1,
  })
  const format = (v: number) => formatStatCount(v, number)
  const axes = lead && rows ? tokenAxes(rows) : undefined
  return (
    <Card
      role="region"
      aria-label={title}
      className="min-w-0 gap-4 rounded-2xl bg-card py-5 shadow-none ring-1 ring-border"
    >
      <CardHeader className="flex flex-row items-center justify-between px-5">
        <CardTitle>
          <h2
            className={
              lead ? "text-xl font-semibold" : "text-base font-semibold"
            }
          >
            {title}
          </h2>
        </CardTitle>
        <Link
          to={to}
          aria-label={"查看" + title + "详情"}
          title={"查看" + title + "详情"}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-ring"
        >
          <HugeiconsIcon icon={ArrowRight01Icon} size={16} aria-hidden="true" />
        </Link>
      </CardHeader>
      <CardContent className="gap-4 px-5 lg:grow">
        {error ? (
          <TableLoadError error={error} onRetry={reload} />
        ) : (
          <div
            className={
              lead
                ? "grid min-w-0 gap-6 lg:grid-cols-[minmax(max-content,1fr)_minmax(0,3fr)] lg:items-center"
                : "min-w-0 lg:contents"
            }
          >
            {lead}
            <div className={lead ? "min-w-0 space-y-4" : "flex min-w-0 flex-col gap-4 lg:grow"}>
              <ul
                aria-label="图例"
                className="flex min-w-0 flex-wrap items-baseline gap-x-5 gap-y-2"
              >
                {series.map((s) => (
                  <li
                    key={s.key}
                    className="inline-flex items-baseline gap-1.5 text-xs text-muted-foreground"
                  >
                    <span
                      className="size-2 self-center rounded-sm"
                      aria-hidden="true"
                      style={{ background: s.color }}
                    />
                    {s.label}
                    {(lead || s.value !== undefined) && (
                      <strong
                        className={
                          lead
                            ? "text-lg font-medium tabular-nums text-foreground"
                            : "font-normal tabular-nums"
                        }
                        title={s.value?.toLocaleString(i18n.language)}
                      >
                        {lead ? (
                          <RollingCount
                            value={s.value}
                            locale={i18n.language}
                          />
                        ) : s.value === undefined ? (
                          "—"
                        ) : (
                          format(s.value)
                        )}
                      </strong>
                    )}
                    {axes && s.key === axes.key && axes.factor > 1 && (
                      <span title="仅放大柱高，悬浮提示为实际用量">
                        （柱高 ×{axes.factor}）
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {rows ? (
                <StatisticsBarChart
                  data={rows}
                  series={series}
                  className={lead ? "h-48 lg:h-60" : "h-40 lg:h-36 lg:min-h-36 lg:grow"}
                  rightAxis={axes}
                  formatTick={format}
                  formatValue={format}
                />
              ) : (
                <StatSkeleton shape="chart" />
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export function OverviewPage() {
  const [days, setDays] = useState(30)
  const { i18n } = useTranslation()
  const num = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 })
  const fmt = (v?: number) => (v === undefined ? "—" : formatStatCount(v, num))
  const model = useStatistics<ModelOverview>(
    "/api/admin/v1/statistics/models/overview"
  )
  const member = useStatistics<MemberOverview>(
    "/api/admin/v1/statistics/session-reporting/members/overview?days=" + days
  )
  const session = useStatistics<SessionOverview>(
    "/api/admin/v1/statistics/session-reporting/sessions/overview"
  )
  const m = days === 1 ? model.data?.hours : model.data?.days.slice(-days)
  const u = member.data?.days
  const s = days === 1 ? session.data?.hours : session.data?.days.slice(-days)
  const sum = (rows: Point[] | undefined, key: string) =>
    rows?.reduce((n, r) => n + Number(r[key]), 0)
  const prior = model.data?.previous_usage?.[days]
  const calls = sum(m, "model_calls")
  const credits = sum(m, "credits")
  return (
    <section className="usage-overview mx-auto flex w-full min-w-0 max-w-[1600px] flex-col gap-5 px-4 py-5 sm:px-6 lg:grow">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">使用概览</h1>
          <p className="mt-1 text-xs text-muted-foreground">
            上海时间 · {days === 1 ? "按小时" : "按日"}统计
          </p>
        </div>
        <StatisticsTimeRange days={days} onChange={setDays} />
      </header>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          [
            "活跃用户",
            member.data?.selected_active,
            member.data?.previous_activity?.active_members,
          ],
          [
            "活跃会话",
            days === 1
              ? session.data?.active_sessions_24h
              : session.data?.active_by_range?.[days],
            member.data?.previous_activity?.active_sessions,
          ],
          [
            "消息数",
            sum(s, "messages"),
            member.data?.previous_activity?.messages,
          ],
        ].map(([label, value, previous]) => (
          <StatisticsMetricCard
            key={label}
            label={String(label)}
            icon={overviewIcons[String(label)]}
            value={fmt(typeof value === "number" ? value : undefined)}
            hint={value?.toLocaleString(i18n.language)}
            comparison={
              typeof value === "number" && (
                <MetricComparison
                  value={value}
                  prior={typeof previous === "number" ? previous : null}
                  days={days}
                  formatPrior={fmt}
                />
              )
            }
          />
        ))}
        <StatisticsMetricCard
          label="成员总数"
          icon={UserMultiple02Icon}
          period="当前"
          value={
            member.data?.total_members.toLocaleString(i18n.language) ?? "—"
          }
        />
      </div>
      <TrendGroup
        title="模型用量"
        to={CONSOLE_ROUTES.realtimeStatus}
        rows={m}
        error={model.error}
        reload={model.reload}
        lead={
          <dl className="flex min-w-0 flex-wrap items-start gap-x-8 gap-y-5 lg:flex-col lg:justify-center lg:gap-7 lg:self-stretch lg:border-e lg:pe-6">
            <div role="group" aria-label="模型调用次数">
              <dt className="text-sm text-muted-foreground">模型调用次数</dt>
              <dd className="mt-2 inline-flex items-center gap-2 whitespace-nowrap sm:gap-3">
                <strong
                  className="text-3xl font-semibold tabular-nums tracking-tight sm:text-4xl xl:text-5xl"
                  title={calls?.toLocaleString(i18n.language)}
                >
                  <RollingCount value={calls} locale={i18n.language} />
                </strong>
                {calls !== undefined && (
                  <MetricComparison
                    value={calls}
                    prior={prior?.model_calls}
                    days={days}
                    formatPrior={fmt}
                  />
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">本期积分消耗</dt>
              <dd
                className="mt-1 text-lg font-medium tabular-nums"
                title={credits?.toLocaleString(i18n.language)}
              >
                {fmt(credits)}
              </dd>
            </div>
          </dl>
        }
        series={[
          {
            key: "input_tokens",
            label: "输入 Token",
            color: statsColor.input,
            value: sum(m, "input_tokens"),
          },
          {
            key: "output_tokens",
            label: "输出 Token",
            color: statsColor.output,
            value: sum(m, "output_tokens"),
          },
        ]}
      />
      <div className="grid min-w-0 items-stretch gap-4 lg:grow lg:grid-cols-2">
        <TrendGroup
          title="成员活动"
          to={CONSOLE_ROUTES.memberAnalysis}
          rows={u}
          error={member.error}
          reload={member.reload}
          series={[
            {
              key: "active_members",
              label: "活跃用户",
              color: statsColor.active,
            },
            {
              key: "new_members",
              label: "新增用户",
              color: statsColor.new,
              value: sum(u, "new_members"),
            },
          ]}
        />
        <TrendGroup
          title="会话活动"
          to={CONSOLE_ROUTES.taskAnalysis}
          rows={s}
          error={session.error}
          reload={session.reload}
          series={[
            {
              key: "active_sessions",
              label: "活跃会话",
              color: statsColor.active,
            },
            {
              key: "new_sessions",
              label: "新建会话",
              color: statsColor.new,
              value: sum(s, "new_sessions"),
            },
          ]}
        />
      </div>
    </section>
  )
}
