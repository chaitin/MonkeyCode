import type { Session } from "@/lib/device-workspace"

export const timestamp = (s: string) => Date.parse(s) || 0
export function timeGroup(session: Session, now = new Date()) {
  const t = Date.parse(session.updatedAt)
  if (!Number.isFinite(t)) return "会话"
  const start = new Date(now).setHours(0, 0, 0, 0)
  if (t >= start) return "今天"
  if (t >= start - 86400000) return "昨天"
  return t >= start - 7 * 86400000 ? "过去 7 天" : "更早"
}
