import { StatSkeleton } from "@/components/statistics-skeleton"
import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { Card } from "@/components/ui/card"
import { cn } from "@/lib/utils"

export function StatisticsMetricCard({
  label,
  value,
  icon,
  period,
  hint,
  comparison,
  compact = false,
  loading = false,
  to,
  valueClassName,
  accessibleLabel = label,
}: {
  label: string
  value: string
  icon?: IconSvgElement
  period?: string
  hint?: string
  comparison?: ReactNode
  compact?: boolean
  loading?: boolean
  to?: string
  valueClassName?: string
  accessibleLabel?: string
}) {
  const { t } = useTranslation()
  return (
    <Card
      role="group"
      aria-label={accessibleLabel}
      aria-busy={loading}
      className={cn(
        "relative min-w-0 gap-4 rounded-2xl bg-card px-4 py-5 text-card-foreground shadow-none ring-1 ring-border",
        !compact && "sm:px-6"
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium text-muted-foreground">
        {icon && (
          <HugeiconsIcon
            icon={icon}
            size={16}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        )}
        <span className="min-w-0">{label}</span>
        {period && (
          <span className="ms-auto text-xs font-normal">{period}</span>
        )}
      </div>
      <div
        className={cn(
          "flex min-h-10 items-center justify-between gap-2",
          compact ? "whitespace-nowrap" : "flex-wrap"
        )}
      >
        {loading ? (
          <StatSkeleton shape="metric" label={t("statistics.loading")} />
        ) : (
          <>
            <strong
              title={hint}
              className={cn(
                "min-w-0 break-words text-3xl font-semibold tabular-nums leading-tight tracking-tight",
                compact && "text-2xl",
                valueClassName
              )}
            >
              {to ? (
                <Link
                  to={to}
                  aria-label={label}
                  className="rounded-sm after:absolute after:inset-0 after:rounded-2xl hover:underline focus-visible:outline-ring"
                >
                  {value}
                </Link>
              ) : (
                value
              )}
            </strong>
            {comparison}
          </>
        )}
      </div>
    </Card>
  )
}
