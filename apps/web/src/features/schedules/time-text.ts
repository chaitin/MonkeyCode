/**
 * [INPUT]: 接收计划的日历日期、钟面时刻、运行时间戳，以及窗口语言与显示时区。
 * [OUTPUT]: 提供计划日期键、排期说明和带可选时区的运行时间。
 * [POS]: 定时任务的展示层。执行记录按时区换算，计划自身的日期和时分直接排版。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function scheduleDayKey(instant: number, zone?: string): string {
  return new Date(instant).toLocaleDateString('sv-SE', { timeZone: zone || undefined })
}

export function wallTimeText(clock: string, language: string, day?: string): string {
  // 日期和时分已经属于计划时区。用固定的 UTC 日历排版可避免再次换算。
  const instant = Date.parse((day || '2000-01-01') + 'T' + clock + ':00Z')
  if (!Number.isFinite(instant)) return [day, clock].filter(Boolean).join(' ')
  return new Intl.DateTimeFormat(language, {
    timeZone: 'UTC', dateStyle: day ? 'long' : undefined, timeStyle: 'short',
  }).format(instant)
}

export function dateText(instant: number, language: string, zone?: string, timeZoneName?: 'short'): string {
  return new Intl.DateTimeFormat(language, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    timeZone: zone || undefined, timeZoneName,
  }).format(instant)
}

export function nextRunText(
  next: number, language: string, zone: string,
  t: (key: string, values: Record<string, string>) => string,
): string {
  // 比较日历日期，夏令时切换日也只相差一天。
  const days = (Date.parse(scheduleDayKey(next, zone)) - Date.parse(scheduleDayKey(Date.now(), zone))) / 86_400_000
  if (days !== 0 && days !== 1) return dateText(next, language, zone)
  const day = new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(days, 'day')
  const time = new Intl.DateTimeFormat(language, { timeZone: zone || undefined, timeStyle: 'short' }).format(next)
  return t('schedule.relativeRunTime', { day, time })
}
