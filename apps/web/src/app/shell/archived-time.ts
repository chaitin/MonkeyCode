/**
 * [INPUT]: 归档时间或更新时间的 ISO 字符串，以及调用方给的当前时刻。
 * [OUTPUT]: 提供归档列表用的相对时间：一小时内写分钟前，一天内写小时前，今年写月日，跨年带年份。
 * [POS]: 侧栏归档行的时间文案；展示由 AppSidebar 负责。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

export type ArchivedListTime =
  | { kind: 'just' }
  | { kind: 'minutes'; count: number }
  | { kind: 'hours'; count: number }
  | { kind: 'date'; month: number; day: number }
  | { kind: 'yearDate'; year: number; month: number; day: number }

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** 无效或空时间返回 null，行上不写假时间。未来时间按刚刚处理，避免时钟偏差写出负数。 */
export function archivedListTime(iso: string | undefined, now = Date.now()): ArchivedListTime | null {
  if (!iso) return null
  const date = new Date(iso)
  const time = date.getTime()
  if (Number.isNaN(time)) return null
  const elapsed = now - time
  if (elapsed < MINUTE) return { kind: 'just' }
  if (elapsed < HOUR) return { kind: 'minutes', count: Math.floor(elapsed / MINUTE) }
  if (elapsed < DAY) return { kind: 'hours', count: Math.floor(elapsed / HOUR) }
  const month = date.getMonth() + 1
  const day = date.getDate()
  const year = date.getFullYear()
  if (year === new Date(now).getFullYear()) return { kind: 'date', month, day }
  return { kind: 'yearDate', year, month, day }
}

export function archivedListTimeLabel(
  iso: string | undefined,
  t: (key: string, values?: Record<string, unknown>) => string,
  now = Date.now(),
): string | null {
  const stamp = archivedListTime(iso, now)
  if (!stamp) return null
  switch (stamp.kind) {
    case 'just': return t('nav.archivedJustNow')
    case 'minutes': return t('nav.archivedMinutes', { count: stamp.count })
    case 'hours': return t('nav.archivedHours', { count: stamp.count })
    case 'date': return t('nav.archivedDate', { month: stamp.month, day: stamp.day })
    case 'yearDate': return t('nav.archivedYearDate', { year: stamp.year, month: stamp.month, day: stamp.day })
  }
}
