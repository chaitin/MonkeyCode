export function ruleText(
  rule: string,
  lang: string,
  t: (key: string, opts?: Record<string, string>) => string,
) {
  if (rule === 'interval') return t('schedule.interval')
  if (rule === 'once' || rule === 'adaptive') return t('schedule.' + rule)
  if (rule.startsWith('cron:')) return rule.slice(5)
  if (rule.startsWith('interval:')) {
    const unit = rule.endsWith('h') ? 'hour' : 'minute'
    const duration = new Intl.NumberFormat(lang, {style:'unit', unit, unitDisplay:'long'}).format(Number(rule.slice(9,-1)))
    return t('schedule.intervalEvery', {duration})
  }
  if (rule === 'daily' || rule === 'weekdays') return t('schedule.' + rule)
  const day = new Intl.DateTimeFormat(lang, {
    weekday: lang.startsWith('zh') ? 'narrow' : 'long',
    timeZone: 'UTC',
  }).format(Date.UTC(2024, 0, 7 + Number(rule)))
  return t('schedule.weekly', { day })
}
