export const statsColor = {
  input: "var(--stat-input)",
  output: "var(--stat-output)",
  new: "var(--stat-new)",
  active: "var(--stat-active)",
  volume: "var(--stat-volume)",
  credits: "var(--stat-credits)",
  unknown: "var(--muted-foreground)",
  other: "var(--chart-2)",
  failure: "var(--destructive)",
  warning: "var(--warning)",
} as const

export const categoryColors = [
  "var(--stat-primary)",
  "var(--stat-secondary)",
  "var(--stat-category-3)",
  "var(--stat-category-4)",
  "var(--stat-category-5)",
  "var(--stat-category-6)",
]

export const modelDistributionColors = [
  "var(--stat-primary)",
  "var(--stat-model-blue)",
  "var(--stat-model-amber)",
  "var(--stat-model-violet)",
  "var(--stat-model-rose)",
  "var(--stat-secondary)",
] as const

export const statBarShape = {
  maxBarSize: 18,
  radius: [6, 6, 0, 0] as [number, number, number, number],
}
