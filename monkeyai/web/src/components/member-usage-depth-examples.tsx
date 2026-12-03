import { StatisticsBarChart } from "@/components/statistics-bar-chart"
import { StatSkeleton } from "@/components/statistics-skeleton"
import { statsColor } from "@/components/statistics-palette"
import type { MouseEvent } from "react"
import { cn } from "@/lib/utils"
import { formatChartCount, formatStatCount } from "@/lib/statistics"
import { Link, useSearchParams } from "react-router-dom"
import type { MemberMessageDepth, MemberOverview } from "@/lib/statistics"
import { CONSOLE_ROUTES } from "@/lib/routes"
import { UserAvatar } from "@/components/user-avatar"
import { Award01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

type DepthProps = {
  data?: MemberMessageDepth
  loading: boolean
  period: string
}
const series = {
  new_members: { label: "新增用户", color: statsColor.new },
  active_members: { label: "活跃用户", color: statsColor.active },
}
function MemberChart({
  title,
  period,
  rows,
  fields,
  hint,
  loading,
}: {
  title: string
  period: string
  rows: { date: string; [key: string]: string | number }[]
  fields: (keyof typeof series)[]
  hint: string
  loading: boolean
}) {
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
  return (
    <Card
      role="figure"
      aria-label={title}
      className="min-w-0 gap-4 rounded-2xl bg-card py-5 shadow-none ring-1 ring-border"
    >
      <CardHeader className="flex items-center justify-between gap-2 px-5">
        <CardTitle>{title}</CardTitle>
        <span className="text-xs text-muted-foreground">{period}</span>
      </CardHeader>
      <CardContent className="min-w-0 flex-1 gap-2 px-4">
        <div className="flex gap-4 text-xs text-muted-foreground">
          {fields.map((k) => (
            <span className="inline-flex items-center gap-1" key={k}>
              <span
                className="size-2 rounded-sm"
                style={{ backgroundColor: series[k].color }}
              />
              {series[k].label}
            </span>
          ))}
        </div>
        {loading ? (
          <StatSkeleton shape="chart" />
        ) : !rows.length ? (
          <p
            role="status"
            className="grid h-44 place-items-center text-sm text-muted-foreground"
          >
            暂无数据
          </p>
        ) : (
          <StatisticsBarChart
            data={rows}
            series={fields.map((k) => ({ key: k, ...series[k] }))}
            className="h-44 lg:min-h-52 lg:flex-1"
            formatTick={(v) => formatStatCount(v, number)}
          />
        )}
        <p className="text-xs text-muted-foreground">{hint}</p>
      </CardContent>
    </Card>
  )
}
export function MemberActivityChart({
  rows,
  period,
  loading,
}: {
  rows: MemberOverview["days"]
  period: string
  loading: boolean
}) {
  return (
    <MemberChart
      title="新增与活跃用户"
      period={period}
      loading={loading}
      rows={rows}
      fields={["new_members", "active_members"]}
      hint="新增按注册时间统计，活跃按每个时间段内有消息记录的成员去重。"
    />
  )
}
export function MemberUsageDepthChart({ data, loading, period }: DepthProps) {
  const values = data?.percentiles ?? []
  const rows = [25, 50, 75, 90, 99]
    .filter((rank) => rank < values.length)
    .map((rank) => ({ rank: "P" + rank, count: values[rank] }))
  const maxCount = Math.max(0, ...rows.map((row) => row.count))
  const markers = [
    { rank: 50, label: "半数成员不超过" },
    { rank: 90, label: "九成成员不超过" },
  ] as const
  return (
    <Card
      role="figure"
      aria-label="成员消息量分布"
      className="min-w-0 gap-4 pb-3 pt-5"
    >
      <CardHeader className="flex items-center justify-between gap-2 px-5">
        <CardTitle title="按成员消息数从低到高排列，包含零消息成员。">
          成员消息量分布
        </CardTitle>
        <span className="text-xs text-muted-foreground">{period}</span>
      </CardHeader>
      <CardContent className="min-w-0 flex-1 gap-4 px-5" aria-busy={loading}>
        {loading ? (
          <StatSkeleton shape="chart" />
        ) : !rows.length ? (
          <p
            role="status"
            className="grid h-44 place-items-center text-sm text-muted-foreground"
          >
            暂无成员数据
          </p>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-3">
              {markers.map(({ rank, label }) => (
                <div key={rank}>
                  <dt className="text-xs text-muted-foreground">
                    {label}（P{rank}）
                  </dt>
                  <dd className="mt-1 text-2xl font-semibold tabular-nums">
                    {formatChartCount(values[rank])}
                    <span className="ms-1 text-xs font-normal text-muted-foreground">
                      条
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
            <ul aria-label="各百分位消息数" className="grid gap-1">
              {rows.map(({ rank, count }) => {
                const emphasized = rank === "P50" || rank === "P90"
                return (
                  <li
                    key={rank}
                    title={
                      rank + " · " + count.toLocaleString("zh-CN") + " 条消息"
                    }
                    className="grid min-h-6 grid-cols-[4ch_minmax(0,1fr)_8ch] items-center gap-3 text-xs tabular-nums"
                  >
                    <span
                      className={
                        emphasized ? "font-semibold" : "text-muted-foreground"
                      }
                    >
                      {rank}
                    </span>
                    <span
                      aria-hidden="true"
                      className="h-2 overflow-hidden rounded-full bg-muted"
                    >
                      <span
                        className={cn(
                          "block h-full rounded-full bg-[var(--stat-volume)]",
                          !emphasized && "opacity-50"
                        )}
                        style={{
                          width:
                            (maxCount ? (100 * count) / maxCount : 0) + "%",
                        }}
                      />
                    </span>
                    <span
                      className={cn("text-end", emphasized && "font-semibold")}
                    >
                      {formatChartCount(count)} 条
                    </span>
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  )
}

const rankOrder = ["order-2", "order-1", "order-3"]

export function MemberMessageRanking({
  data,
  period,
  loading,
  error,
}: DepthProps & { error?: string }) {
  const [params] = useSearchParams()
  const members = (data?.top_members ?? []).slice(0, 15)
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
  const link = (id: string) => {
    const search = new URLSearchParams(params)
    search.set("user_id", id)
    return {
      pathname: CONSOLE_ROUTES.memberAnalysis,
      search: search.toString(),
      hash: "#member-details",
    }
  }
  const scroll = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)
      document
        .getElementById("member-details")
        ?.scrollIntoView({ block: "start" })
  }
  return (
    <Card
      role="region"
      aria-label="成员消息排行"
      className="min-w-0 gap-4 rounded-2xl bg-card py-5 shadow-none ring-1 ring-border"
    >
      <CardHeader className="flex flex-row items-center gap-2 px-5">
        <HugeiconsIcon
          icon={Award01Icon}
          size={18}
          className="text-muted-foreground"
        />
        <CardTitle className="flex-1">成员消息排行</CardTitle>
        <span className="text-xs text-muted-foreground">{period} · TOP 15</span>
      </CardHeader>
      <CardContent className="min-w-0 gap-4 px-4 sm:px-5">
        {loading ? (
          <StatSkeleton shape="rows" />
        ) : error || !members.length ? (
          <p
            role={error ? "alert" : "status"}
            className="py-10 text-center text-sm text-muted-foreground"
          >
            {error ? "成员加载失败" : period + "暂无成员消息记录"}
          </p>
        ) : (
          <>
            <ol
              aria-label="消息数前三名"
              className="flex items-end justify-center gap-2 rounded-xl bg-muted/40 px-2 py-3"
            >
              {members.slice(0, 3).map((m, i) => {
                const name = m.name || m.email
                return (
                  <li
                    key={m.id}
                    className={cn(
                      "min-w-0 max-w-[34%] flex-1",
                      rankOrder[i],
                      i === 0 && "pb-2"
                    )}
                  >
                    <Link
                      to={link(m.id)}
                      preventScrollReset
                      onClick={scroll}
                      title={
                        name + " · " + m.messages.toLocaleString() + " 条消息"
                      }
                      aria-label={
                        "第 " +
                        (i + 1) +
                        " 名，" +
                        name +
                        "，" +
                        m.messages +
                        " 条消息"
                      }
                      className="group flex flex-col items-center rounded-lg text-center focus-visible:outline-ring"
                    >
                      <div className="relative mb-2.5">
                        <UserAvatar
                          src={m.avatar_url}
                          size="lg"
                          className={cn(
                            "ring-2 ring-offset-1 ring-offset-card",
                            i === 0
                              ? "size-14 ring-[var(--stat-rank-gold)] data-[size=lg]:size-14"
                              : "size-10 ring-border data-[size=lg]:size-10"
                          )}
                        />
                        <span className="absolute -bottom-1.5 left-1/2 grid size-5 -translate-x-1/2 place-items-center rounded-full bg-foreground text-xs font-bold tabular-nums text-background ring-2 ring-card">
                          {i + 1}
                        </span>
                      </div>
                      <span className="block w-full truncate px-1 text-sm font-semibold group-hover:underline">
                        {name}
                      </span>
                      <span className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                        {formatStatCount(m.messages, number)} 条
                      </span>
                    </Link>
                  </li>
                )
              })}
            </ol>
            {members.length > 3 && (
              <ol
                start={4}
                aria-label="第四名起成员消息排名"
                className="space-y-0.5 px-1"
              >
                {members.slice(3).map((m, i) => (
                  <li key={m.id}>
                    <Link
                      to={link(m.id)}
                      preventScrollReset
                      onClick={scroll}
                      className="grid grid-cols-[2ch_auto_minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-2 py-2 text-sm hover:bg-muted focus-visible:outline-ring"
                    >
                      <span className="font-mono text-muted-foreground">
                        {String(i + 4).padStart(2, "0")}
                      </span>
                      <UserAvatar src={m.avatar_url} />
                      <span title={m.name || m.email} className="truncate">
                        {m.name || m.email}
                      </span>
                      <span
                        title={m.messages.toLocaleString() + " 条消息"}
                        className="tabular-nums"
                      >
                        {formatStatCount(m.messages, number)}{" "}
                        <small className="text-muted-foreground">条</small>
                      </span>
                    </Link>
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
