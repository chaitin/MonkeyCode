export function bytes(value?: number) {
  if (value === undefined || !Number.isFinite(value) || value < 0) return "—"
  const unit = value >= 1000 ** 4 ? "TB" : value >= 1000 ** 3 ? "GB" : "MB"
  const scale =
    unit === "TB" ? 1000 ** 4 : unit === "GB" ? 1000 ** 3 : 1000 ** 2
  return `${(value / scale).toFixed(1)} ${unit}`
}

export function percent(value?: number) {
  return value !== undefined &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 100
    ? `${value.toFixed(1)}%`
    : "—"
}

export function usagePercent(used: number | undefined, total: number) {
  return used !== undefined && total > 0 ? (used / total) * 100 : undefined
}
