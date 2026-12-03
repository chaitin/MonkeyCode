import { StatisticsBarChart } from "@/components/statistics-bar-chart"
import { formatChartCount } from "@/lib/statistics"
import { StatSkeleton, MetricSkeletons } from "@/components/statistics-skeleton"
import { useStatistics } from "@/hooks/use-statistics"
import { BlockStatus } from "@/components/statistics-block"
import { StatisticsMetricCard } from "@/components/statistics-metric-card"
import { useState, type ReactNode } from "react"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import {
  Layers01Icon,
  UserGroupIcon,
  Task01Icon,
  TaskDaily01Icon,
  AiChat02Icon,
} from "@hugeicons/core-free-icons"
import { statsColor } from "@/components/statistics-palette"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Select,
  SelectValue,
  SelectTrigger,
  SelectContent,
  SelectItem,
} from "@/components/ui/select"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { MetricComparison } from "@/components/metric-comparison"
import { TablePagination } from "@/components/table-pagination"
import { StatisticsTimeRange } from "@/components/statistics-time-range"
import { reportPaths } from "@/lib/session-reporting"
import { ResourceAnalysisPage as LegacyResourceAnalysisPage } from "./resource-analysis-page"

const names = {
  skill: "技能",
  expert: "专家",
  connector: "连接器",
  knowledge_base: "知识库",
  rule: "规则",
} as const
const units = {
  skill: "触发次数",
  expert: "执行轮数",
  connector: "调用次数",
  knowledge_base: "检索次数",
  rule: "应用轮数",
}
type Kind = keyof typeof names
type Counts = { users: number; tasks: number; uses: number }
type Summary = Counts & { resources: number }
type Item = Counts & {
  key: string
  name: string | null
  source: string | null
  failed: number | null
  known: number | null
  p95: number | null
  available: number
  adopted: number | null
}
type Data = {
  enabled: true
  summary: Summary
  summary_observed: boolean
  previous_summary: Summary | null
  coverage_from: string | null
  usage_from: string | null
  items: Item[]
  trend: (Counts & { day: string })[]
  tools: { tool: string; calls: number; failed: number }[]
}
const label = (r: Item) =>
  r.name ||
  ({ general: "通用助理", unknown: "历史未知", unattributed: "未归属" }[
    r.key
  ] ??
    r.key)
const rate = (n: number | null, total: number | null) =>
  n === null || !total
    ? "—"
    : ((100 * n) / total).toLocaleString(undefined, {
        maximumFractionDigits: 1,
      }) + "%"

const format = (n: number | null) => (n === null ? "—" : n.toLocaleString())
const specialKeys = ["unknown", "unattributed"]
const sourceNames: Record<string, string> = {
  builtin: "内置",
  local: "本地",
  package: "资源包",
  system: "系统",
  user: "个人",
}
function Panel({
  title,
  icon,
  action,
  children,
  compact = false,
}: {
  title: string
  icon: IconSvgElement
  action?: ReactNode
  children: ReactNode
  compact?: boolean
}) {
  return (
    <Card className="min-w-0 gap-4 rounded-2xl bg-card py-5 text-card-foreground shadow-none ring-1 ring-border">
      <CardHeader className="flex min-h-6 items-center gap-2 px-4 sm:px-6">
        <HugeiconsIcon
          icon={icon}
          size={16}
          strokeWidth={1.75}
          className="shrink-0 text-muted-foreground"
        />
        <CardTitle
          role="heading"
          aria-level={2}
          className="min-w-0 flex-1 truncate text-sm font-medium text-muted-foreground"
          title={title}
        >
          {title}
        </CardTitle>
        {action}
      </CardHeader>
      <CardContent
        className={compact ? "min-w-0 px-0" : "min-w-0 px-4 sm:px-6"}
      >
        {children}
      </CardContent>
    </Card>
  )
}
function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="grid min-h-24 place-content-center text-center text-sm text-muted-foreground">
      {children}
    </p>
  )
}
function Picker({
  name,
  value,
  options,
  change,
}: {
  name: string
  value: string
  options: Record<string, string>
  change: (value: string) => void
}) {
  const items = Object.entries(options).map(([value, label]) => ({
    value,
    label,
  }))
  return (
    <Select items={items} value={value} onValueChange={(v) => v && change(v)}>
      <SelectTrigger aria-label={name} size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false}>
        {items.map((i) => (
          <SelectItem key={i.value} value={i.value}>
            {i.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function ResourcePanel() {
  const [kind, setKind] = useState<Kind>("skill"),
    [days, setDays] = useState(30),
    [selected, setSelected] = useState(""),
    [metric, setMetric] = useState<keyof Counts>("tasks"),
    [failure, setFailure] = useState(false)
  const [page, setPage] = useState(1),
    [pageSize, setPageSize] = useState(10)
  const base =
    reportPaths.resources +
    "/panel?" +
    new URLSearchParams({ kind, days: String(days) })
  const activity = useStatistics<Omit<Data, "items"> | { enabled: false }>(
    base + "&block=activity&resource=" + encodeURIComponent(selected)
  )
  const items = useStatistics<
    Pick<Data, "enabled" | "items"> | { enabled: false }
  >(base + "&block=items")
  if (activity.data?.enabled === false || items.data?.enabled === false)
    return <LegacyResourceAnalysisPage />
  const data = activity.data,
    unknown =
      (kind === "knowledge_base" || kind === "rule") &&
      !data?.usage_from &&
      data?.summary.uses === 0
  const rows = [...(items.data?.items ?? [])].sort((a, b) =>
    failure ? (b.failed ?? 0) - (a.failed ?? 0) : b.tasks - a.tasks
  )
  const trend = data?.trend ?? [],
    selectedName = rows.find((r) => r.key === selected),
    identified = rows.filter((r) => !specialKeys.includes(r.key)),
    currentPage = Math.min(
      page,
      Math.max(1, Math.ceil(identified.length / pageSize))
    ),
    visibleRows = identified.slice(
      (currentPage - 1) * pageSize,
      currentPage * pageSize
    ),
    hasFailures = kind === "skill" || kind === "connector"
  const top = identified
    .filter((r) => r.uses > 0)
    .sort(
      (a, b) =>
        b.uses - a.uses || b.tasks - a.tasks || a.key.localeCompare(b.key)
    )
    .slice(0, 10)
  const rankingTitle = names[kind] + " TOP 10"
  const columns = [
    "资源",
    "来源",
    "人数",
    "任务数",
    units[kind],
    ...(kind === "connector" ? ["P95 毫秒"] : []),
    ...(hasFailures ? ["失败数", "失败率"] : []),
  ]
  const metrics = [
    {
      key: "resources",
      icon: Layers01Icon,
      title: "活跃" + names[kind] + "数",
    },
    { key: "users", icon: UserGroupIcon, title: "使用成员数" },
    { key: "tasks", icon: Task01Icon, title: "涉及任务数" },
    { key: "uses", icon: AiChat02Icon, title: "总" + units[kind] },
  ] as const
  return (
    <section className="mx-auto flex w-full min-w-0 max-w-[1600px] flex-1 flex-col gap-4 px-4 py-5 text-foreground sm:px-6">
      <h1 className="sr-only">资源</h1>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          value={kind}
          onValueChange={(value) => {
            setKind(value as Kind)
            setSelected("")
            setFailure(false)
            setPage(1)
          }}
        >
          <TabsList aria-label="资源类型">
            {(Object.keys(names) as Kind[]).map((k) => (
              <TabsTrigger
                key={k}
                value={k}
                className="data-active:bg-primary data-active:text-primary-foreground dark:data-active:bg-primary dark:data-active:text-primary-foreground"
              >
                {names[k]}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <StatisticsTimeRange
            days={days}
            onChange={(v) => {
              setDays(v)
              setPage(1)
            }}
          />
        </div>
      </div>
      {data ? (
        <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-3">
          {metrics.map(({ key, title, icon }) => (
            <StatisticsMetricCard
              key={key}
              label={title}
              icon={icon}
              value={unknown ? "未采集" : format(data.summary[key])}
              valueClassName={
                unknown ? "text-xl text-muted-foreground" : undefined
              }
              comparison={
                <MetricComparison
                  value={data.summary[key]}
                  prior={data.previous_summary?.[key]}
                  observed={data.summary_observed}
                  days={days}
                />
              }
            />
          ))}
        </div>
      ) : (
        <BlockStatus
          skeleton={
            <MetricSkeletons
              columns="grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))]"
              labels={metrics.map((m) => m.title)}
            />
          }
          label="资源指标"
          {...activity}
        />
      )}
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel
          title={
            (days === 1 ? "每小时使用趋势" : "每日使用趋势") +
            (selectedName ? " · " + label(selectedName) : "")
          }
          icon={TaskDaily01Icon}
          action={
            <Picker
              name="趋势指标"
              value={metric}
              options={{
                tasks: "使用任务数",
                users: "使用人数",
                uses: units[kind],
              }}
              change={(v) => setMetric(v as keyof Counts)}
            />
          }
        >
          {selected && (
            <Button
              variant="link"
              size="xs"
              className="self-start px-0"
              onClick={() => setSelected("")}
            >
              查看全部
            </Button>
          )}
          {trend.length > 0 && (
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <strong className="text-3xl font-semibold tabular-nums tracking-tight">
                {formatChartCount(trend[trend.length - 1][metric])}
              </strong>
              <span className="text-xs text-muted-foreground">
                {trend[trend.length - 1].day} ·{" "}
                {metric === "uses"
                  ? units[kind]
                  : metric === "tasks"
                    ? "使用任务数"
                    : "使用人数"}
              </span>
            </div>
          )}
          {!data ? (
            <BlockStatus
              skeleton={<StatSkeleton shape="chart" />}
              label="使用趋势"
              {...activity}
            />
          ) : trend.length ? (
            <StatisticsBarChart
              data={trend}
              dateKey="day"
              series={[
                {
                  key: metric,
                  label:
                    metric === "uses"
                      ? units[kind]
                      : metric === "tasks"
                        ? "使用任务数"
                        : "使用人数",
                  color:
                    metric === "uses" ? statsColor.volume : statsColor.active,
                },
              ]}
              className="h-48 sm:h-56 xl:h-64"
            />
          ) : (
            <Empty>{unknown ? "未采集" : "无使用记录"}</Empty>
          )}
          <p className="text-xs text-muted-foreground">
            {days === 1 ? "近 24 小时按上海时间逐小时统计" : "按上海自然日统计"}
            ；任务数按顶层会话去重。
          </p>
        </Panel>
        <Panel
          title={rankingTitle}
          icon={Layers01Icon}
          action={
            <span className="text-xs text-muted-foreground">
              按{units[kind]}降序
            </span>
          }
        >
          {!items.data ? (
            <BlockStatus
              skeleton={<StatSkeleton shape="rows" />}
              label="资源排行"
              {...items}
            />
          ) : top.length ? (
            <ol aria-label={rankingTitle} className="space-y-1">
              {top.map((r, index) => (
                <li key={r.key}>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="relative isolate grid w-full grid-cols-[2ch_minmax(0,1fr)_max-content] items-center gap-2 overflow-hidden px-2 text-start aria-pressed:bg-muted"
                    aria-pressed={selected === r.key}
                    onClick={() => setSelected(r.key)}
                  >
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0.5 start-0 -z-10 rounded-e-md bg-[var(--stat-volume)]"
                      style={{
                        width: (100 * r.uses) / top[0].uses + "%",
                        opacity:
                          index < 3
                            ? 0.35 - index * 0.04
                            : 0.24 - (index - 3) * 0.02,
                      }}
                    />
                    <span className="text-xs tabular-nums">{index + 1}</span>
                    <span className="truncate" title={label(r)}>
                      {label(r)}
                    </span>
                    <span className="text-end font-mono tabular-nums">
                      {formatChartCount(r.uses)}
                    </span>
                  </Button>
                </li>
              ))}
            </ol>
          ) : (
            <Empty>{unknown ? "未采集" : "暂无已识别资源的使用记录"}</Empty>
          )}
        </Panel>
      </div>
      {items.data ? (
        <Panel
          title="资源明细"
          icon={Layers01Icon}
          compact
          action={
            hasFailures && (
              <Picker
                name="明细排序"
                value={failure ? "failed" : "tasks"}
                options={{ tasks: "按使用任务数", failed: "按失败次数" }}
                change={(v) => {
                  setFailure(v === "failed")
                  setPage(1)
                }}
              />
            )
          }
        >
          <Table
            aria-label="资源明细"
            className="text-start [&_tr>:first-child]:ps-4 sm:[&_tr>:first-child]:ps-6 [&_tr>:last-child]:pe-4 sm:[&_tr>:last-child]:pe-6"
          >
            <TableHeader>
              <TableRow>
                {columns.map((h) => (
                  <TableHead key={h} className="text-start">
                    {h}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleRows.map((r) => (
                <TableRow
                  key={r.key}
                  data-state={selected === r.key ? "selected" : undefined}
                >
                  <TableCell>
                    <Button
                      variant="link"
                      size="sm"
                      className="max-w-56 justify-start px-0"
                      onClick={() => setSelected(r.key)}
                    >
                      <span className="truncate" title={label(r)}>
                        {label(r)}
                      </span>
                    </Button>
                  </TableCell>
                  <TableCell>
                    {r.source ? (
                      <Badge variant="secondary">
                        {sourceNames[r.source] ?? r.source}
                      </Badge>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  {[
                    unknown ? "—" : format(r.users),
                    unknown ? "—" : format(r.tasks),
                    unknown ? "未采集" : format(r.uses),
                    ...(kind === "connector"
                      ? [format(r.p95 === null ? null : Math.round(r.p95))]
                      : []),
                    ...(hasFailures
                      ? [format(r.failed), rate(r.failed, r.known)]
                      : []),
                  ].map((cell, i) => (
                    <TableCell
                      key={i}
                      className="text-start font-mono tabular-nums"
                    >
                      {cell}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
              {!identified.length && (
                <TableRow>
                  <TableCell colSpan={columns.length}>
                    <Empty>{unknown ? "未采集" : "暂无资源明细"}</Empty>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          {identified.length > 0 && (
            <TablePagination
              page={currentPage}
              pageSize={pageSize}
              pageSizeOptions={["10", "20", "50", "100", "200", "500"]}
              itemCount={visibleRows.length}
              total={identified.length}
              loading={false}
              onPageSizeChange={(n) => {
                setPageSize(n)
                setPage(1)
              }}
              onPrevious={() => setPage(currentPage - 1)}
              onNext={() => setPage(currentPage + 1)}
            />
          )}
          {rows
            .filter((r) => specialKeys.includes(r.key))
            .map((r) => (
              <div
                key={r.key}
                className="flex flex-wrap items-center gap-x-3 border-t px-4 pt-2 text-xs text-muted-foreground"
              >
                <Button
                  variant="link"
                  size="xs"
                  onClick={() => setSelected(r.key)}
                >
                  {label(r)}
                </Button>
                <span>
                  {format(r.users)} 人 · {format(r.tasks)} 个任务 ·{" "}
                  {format(r.uses)} 次
                  {r.failed !== null && " · 失败 " + format(r.failed) + " 次"}
                </span>
              </div>
            ))}
        </Panel>
      ) : (
        <BlockStatus label="资源明细" {...items} />
      )}
      {data && data.tools.length > 0 && (
        <Panel title="所选连接器的工具" icon={Layers01Icon} compact>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>工具</TableHead>
                <TableHead className="text-end">调用次数</TableHead>
                <TableHead className="text-end">失败次数</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.tools.map((t) => (
                <TableRow key={t.tool}>
                  <TableCell>{t.tool}</TableCell>
                  <TableCell className="text-end tabular-nums">
                    {format(t.calls)}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">
                    {format(t.failed)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
      )}
    </section>
  )
}
