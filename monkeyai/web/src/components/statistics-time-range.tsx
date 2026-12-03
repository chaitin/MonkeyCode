import { StatisticsGroupSelect } from "@/components/statistics-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

const options = [1, 7, 30, 90].map((days) => ({
  value: String(days),
  label: days === 1 ? "近 24 小时" : "近 " + days + " 天",
}))

export function StatisticsTimeRange({
  days,
  onChange,
  includeHourly = true,
}: {
  days: number
  onChange: (days: number) => void
  includeHourly?: boolean
}) {
  const items = includeHourly ? options : options.filter((o) => o.value !== "1")
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
      <StatisticsGroupSelect />
      <Select
        items={items}
        value={String(days)}
        onValueChange={(v) => {
          if (v) onChange(Number(v))
        }}
      >
        <SelectTrigger aria-label="时间范围" size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="start" alignItemWithTrigger={false}>
          {items.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
