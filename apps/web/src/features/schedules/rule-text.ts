/**
 * [INPUT]: 读取时间规则、时刻、界面语言与词表，复用 time-text 排版钟面时刻。
 * [OUTPUT]: 转换单时刻规则，生成频率说明。
 * [POS]: 供编辑器、任务卡和会话提醒共用排期描述。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { wallTimeText } from './time-text'

// 只解读能用单个时刻和星期完整表示的规则；其他表达式原样保留。
export function cronPreset(rule: string) {
  if (!rule.startsWith('cron:')) return null
  const parts=rule.slice(5).trim().split(/\s+/)
  const [minute,hour,dom,month,days]=parts
  if(parts.length!==5 || !/^\d{1,2}$/.test(minute!) || +minute!>59 || !/^\d{1,2}$/.test(hour!) || +hour!>23 || dom!=='*' || month!=='*') return null
  const preset=days==='*' ? 'daily' : days==='1-5' || days==='1,2,3,4,5' ? 'weekdays' : /^[0-7]$/.test(days!) ? String(+days!%7) : null
  return preset ? {preset,clock:hour!.padStart(2,'0')+':'+minute!.padStart(2,'0')} : null
}

export function presetCron(preset:string,clock:string) {
  const [h,m]=clock.split(':').map(Number)
  return 'cron:'+m+' '+h+' * * '+(preset==='daily'?'*':preset==='weekdays'?'1-5':preset)
}

export function ruleText(
  rule: string,
  lang: string,
  t: (key: string, opts?: Record<string, string>) => string,
): string {
  if (rule === 'interval') return t('schedule.interval')
  if (rule === 'once' || rule === 'adaptive') return t('schedule.' + rule)
  if (rule === 'custom') return t('schedule.customRule')
  if (rule.startsWith('cron:')) {const simple=cronPreset(rule); return simple ? ruleText(simple.preset,lang,t)+' · '+wallTimeText(simple.clock,lang) : t('schedule.customRule')}
  if (rule.startsWith('interval:')) {
    const unit = rule.endsWith('h') ? 'hour' : 'minute'
    const duration = new Intl.NumberFormat(lang, {style:'unit', unit, unitDisplay:'long'}).format(Number(rule.slice(9,-1)))
    return t('schedule.intervalEvery', {duration})
  }
  if (rule === 'daily' || rule === 'weekdays') return t('schedule.' + rule)
  if (!/^[0-6]$/.test(rule)) return t('schedule.unsupportedRule')
  const day = new Intl.DateTimeFormat(lang, {
    weekday: lang.startsWith('zh') ? 'narrow' : 'long',
    timeZone: 'UTC',
  }).format(Date.UTC(2024, 0, 7 + Number(rule)))
  return t('schedule.weekly', { day })
}
