export function MetricComparison({
  value,
  prior,
  observed = true,
  days,
  formatPrior = (n) => n.toLocaleString(),
}: {
  value: number
  prior?: number | null
  observed?: boolean
  days: number
  formatPrior?: (value: number) => string
}) {
  const comparable = observed && prior != null
  const direction = !comparable || value === prior ? 0 : value > prior ? 1 : -1
  const tone =
    direction > 0
      ? "text-[var(--success)]"
      : direction < 0
        ? "text-[var(--destructive)]"
        : "text-muted-foreground"
  const tint =
    direction > 0
      ? "bg-[rgb(var(--success-rgb)/0.1)]"
      : direction < 0
        ? "bg-[rgb(var(--destructive-rgb)/0.1)]"
        : "bg-muted"
  const percent = prior ? Math.abs((100 * (value - prior)) / prior) : 0
  const change = !comparable
    ? "无可比数据"
    : !direction
      ? "持平"
      : prior === 0
        ? value > 0
          ? "新增"
          : "由零转负"
        : percent < 0.1
          ? "不足 0.1%"
          : percent.toLocaleString("zh-CN", { maximumFractionDigits: 1 }) + "%"
  const detail =
    prior == null ? "上期无可比数据" : "上期 " + formatPrior(prior)
  return (
    <div
      className={
        "ms-auto flex shrink-0 flex-col items-end gap-0.5 text-xs leading-tight " + tone
      }
    >
      <span
        title={detail}
        className={
          "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 font-medium tabular-nums " +
          tint
        }
      >
        {direction !== 0 && (
          <>
            <span aria-hidden="true">{direction > 0 ? "↗" : "↘"}</span>
            <span className="sr-only">{direction > 0 ? "上升" : "下降"}</span>
          </>
        )}
        {change}
      </span>
      <span className="text-[0.625rem] text-muted-foreground">
        较前 {days === 1 ? "24 小时" : days + " 天"}
      </span>
    </div>
  )
}
