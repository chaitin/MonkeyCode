/**
 * [INPUT]: 接收归档时间、当前时刻及窗口语言，读取「刚刚」的界面词条。
 * [OUTPUT]: 一小时内按分钟、一天内按小时显示相对时间。今年显示月日，跨年带年份。
 * [POS]: SessionSidebarItem 复用当前窗口的 Intl 格式，随语言切换日期顺序、数字和复数。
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

function timeFormats(locale: string) {
  return {
    locale,
    relative: new Intl.RelativeTimeFormat(locale, { style: 'narrow' }),
    date: new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }),
    yearDate: new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' }),
  }
}

// 同一窗口的可见归档行共用格式器，语言改变时替换。
let formats: ReturnType<typeof timeFormats> | undefined

export function archivedListTimeLabel(
  iso: string | undefined,
  t: (key: string) => string,
  locale: string,
  now = Date.now(),
): string | null {
  const stamp = archivedListTime(iso, now)
  if (!iso || !stamp) return null
  if (stamp.kind === 'just') return t('nav.archivedJustNow')
  if (formats?.locale !== locale) formats = timeFormats(locale)
  switch (stamp.kind) {
    case 'minutes': return formats.relative.format(-stamp.count, 'minute')
    case 'hours': return formats.relative.format(-stamp.count, 'hour')
    case 'date':
    case 'yearDate': return formats[stamp.kind].format(new Date(iso))
  }
}
