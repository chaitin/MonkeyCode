import { createContext, useContext, useEffect, useState } from "react"
import { api } from "@/lib/api"
import { useBranding } from "@/hooks/use-branding"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

export const StatisticsGroup = createContext<{
  value: string
  onChange: (id: string) => void
} | null>(null)
export function useGroupPath(path: string) {
  const group = useContext(StatisticsGroup)?.value
  return group
    ? path +
        (path.includes("?") ? "&" : "?") +
        "scope_group_id=" +
        encodeURIComponent(group)
    : path
}
export function StatisticsGroupSelect() {
  const { branding } = useBranding()
  const filter = useContext(StatisticsGroup)
  const enabled = filter !== null
  const [groups, setGroups] = useState<{ id: string; name: string }[]>()
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!enabled) return
    const c = new AbortController()
    setError(false)
    api<{ items: { id: string; name: string }[] }>(
      "/api/admin/v1/statistics/groups",
      { signal: c.signal, cache: "no-store" }
    )
      .then((r) => {
        if (!c.signal.aborted) setGroups(r.items)
      })
      .catch(() => {
        if (!c.signal.aborted) setError(true)
      })
    return () => c.abort()
  }, [retry, enabled])
  if (!filter) return null
  const { value, onChange } = filter
  const items = [
    { value: "all", label: branding.workspace_name },
    ...(groups ?? []).map((g) => ({ value: g.id, label: g.name })),
  ]
  return (
    <div className="flex min-w-0 items-center gap-2">
      {error && (
        <button
          type="button"
          className="text-xs text-muted-foreground"
          onClick={() => setRetry((n) => n + 1)}
        >
          重新加载分组
        </button>
      )}
      <Select
        items={items}
        value={value || "all"}
        onValueChange={(v) => {
          if (v) onChange(v === "all" ? "" : v)
        }}
      >
        <SelectTrigger aria-label="统计分组" size="sm" className="max-w-40">
          <SelectValue>
            {items.find((i) => i.value === (value || "all"))?.label ??
              (groups ? "当前分组不可用" : "正在加载分组…")}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {items.map((i) => (
            <SelectItem key={i.value} value={i.value}>
              {i.label}
            </SelectItem>
          ))}
          {!groups?.length && (
            <div
              role="status"
              className="px-2 py-1.5 text-xs text-muted-foreground"
            >
              {error
                ? "分组加载失败"
                : groups
                  ? "暂无可选分组"
                  : "正在加载分组…"}
            </div>
          )}
        </SelectContent>
      </Select>
    </div>
  )
}
