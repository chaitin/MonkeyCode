import { StatSkeleton } from "@/components/statistics-skeleton"
import { Activity01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  formatStatCount,
  type ModelMessageDistribution,
} from "@/lib/statistics"

import {
  modelDistributionColors,
  statsColor,
} from "@/components/statistics-palette"

export function ModelMessageDistributionCard({
  distribution,
  days,
  loading,
}: {
  distribution?: ModelMessageDistribution
  days: number
  loading: boolean
}) {
  const { t, i18n } = useTranslation()
  const key = "pages.sessionReporting.taskAnalysis"
  const title = t(`${key}.modelMessageDistribution`)
  const locale = i18n.resolvedLanguage ?? i18n.language
  const number = new Intl.NumberFormat(locale)
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  })
  const compact = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const rows = distribution?.models ?? []
  const total = distribution?.total_messages ?? 0
  const ranked = rows
    .filter((m) => m.id && m.name)
    .sort((a, b) => b.messages - a.messages || a.id!.localeCompare(b.id!))
  const rest = ranked.slice(6)
  const known = ranked.reduce((sum, m) => sum + m.messages, 0)
  const unknown = total - known
  const entries = ranked
    .slice(0, 6)
    .map((m) => ({ id: m.id!, name: m.name!, count: m.messages }))
  if (rest.length)
    entries.push({
      id: "other",
      name: t(key + ".otherModels") + "（" + rest.length + "）",
      count: rest.reduce((sum, m) => sum + m.messages, 0),
    })
  if (unknown > 0)
    entries.push({
      id: "unknown",
      name: t(key + ".unknownModel"),
      count: unknown,
    })
  const segments = entries.map((entry, i) => ({
    ...entry,
    share: percent.format(entry.count / total),
    color:
      entry.id === "unknown"
        ? statsColor.unknown
        : entry.id === "other"
          ? statsColor.other
          : modelDistributionColors[i % modelDistributionColors.length],
  }))
  return (
    <Card
      className="min-w-0 gap-4 rounded-2xl bg-card py-5 shadow-none ring-1 ring-border"
      role="region"
      aria-label={title}
    >
      <CardHeader className="flex min-h-7 flex-row items-center gap-2 px-5 py-0">
        <HugeiconsIcon
          icon={Activity01Icon}
          size={16}
          className="text-muted-foreground"
        />
        <CardTitle className="flex-1">{title}</CardTitle>
        <span className="text-xs text-muted-foreground">
          {days === 1 ? "近 24 小时" : "近 " + days + " 天"}
        </span>
      </CardHeader>
      <CardContent className="px-5" aria-busy={loading}>
        {loading ? (
          <StatSkeleton shape="distribution" label={t("statistics.loading")} />
        ) : !distribution || !total ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {distribution ? "所选时段没有消息记录" : "模型分布暂不可用"}
          </p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              共 {formatStatCount(total, compact)} 条消息，按消息数计算占比
            </p>
            <div
              data-slot="model-message-distribution-bar"
              role="group"
              aria-label="模型消息占比"
              className="flex h-3 w-full overflow-hidden rounded-full bg-muted"
            >
              {segments.map(({ id, name, count, share, color }) => {
                const hint = t(key + ".modelMessageDistributionDetail", {
                  model: name,
                  amount: formatStatCount(count, compact),
                  percent: share,
                })
                return (
                  <Tooltip key={id}>
                    <TooltipTrigger
                      render={
                        <span
                          tabIndex={0}
                          data-model-id={id}
                          data-count={count}
                          aria-label={hint}
                          className="h-full border-e border-card/70 last:border-0 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2"
                          style={{
                            width: (100 * count) / total + "%",
                            backgroundColor: color,
                          }}
                        />
                      }
                    />
                    <TooltipContent>{hint}</TooltipContent>
                  </Tooltip>
                )
              })}
            </div>
            <ul
              data-slot="model-message-distribution-legend"
              className="flex flex-wrap gap-x-5 gap-y-2 text-xs"
            >
              {segments.map(({ id, name, count, share, color }) => (
                <li
                  key={id}
                  className="inline-flex max-w-full items-center gap-1.5"
                  title={name + " · " + number.format(count) + " 条消息"}
                >
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                  <span className="truncate">{name}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {formatStatCount(count, compact)} · {share}
                  </span>
                </li>
              ))}
            </ul>
            {unknown > 0 && (
              <p className="rounded-md bg-muted/60 px-3 py-2 text-sm text-muted-foreground">
                未识别模型：{formatStatCount(unknown, compact)} 条消息（
                {percent.format(unknown / total)}
                ）。这些消息没有可核实的模型名称。
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
