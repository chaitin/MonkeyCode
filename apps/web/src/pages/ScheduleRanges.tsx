import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { dateKey, fromDateKey, localDay } from './ScheduleWeek'
import { ScheduleChevron } from './ScheduleChevron'
import { ScheduleClockSegment, twoDigits } from './ScheduleClockSegment'

export function StartTimePicker({ start, onChange }: {
  start: string; onChange: (start: string) => void
}) {
  const { t } = useTranslation()
  const hours = useRef<HTMLInputElement>(null), minutes = useRef<HTMLInputElement>(null)
  const [hour = '00', minute = '00'] = start.split(':')
  const hint = t('schedule.clockAdjustHint')
  return <div className="schedule-time-field composer-card-field" role="group" aria-label={t('schedule.startTime')} title={hint}>
    <label htmlFor="schedule-start-hour">{t('schedule.startTime')}</label>
    <span className="schedule-clock-face">
      <ScheduleClockSegment id="schedule-start-hour" label={t('schedule.hours')} max={23} value={Number(hour)} input={hours} next={minutes}
        onChange={n => onChange(twoDigits(n) + ':' + minute)} onPasteClock={onChange} />
      <span className="schedule-clock-colon" aria-hidden="true">:</span>
      <ScheduleClockSegment label={t('schedule.minutes')} max={59} value={Number(minute)} input={minutes} previous={hours}
        onChange={n => onChange(twoDigits(Number(hour)) + ':' + twoDigits(n))} onPasteClock={onChange} />
    </span>
  </div>
}

export function DateRangePicker({
  start,
  earliest = start,
  initiallyOpen = false,
  singleDay = false,
  end,
  onChange,
  label,
  longTerm,
  prevYear,
  nextYear,
  prevMonth,
  nextMonth,
}: {
  start: string
  earliest?: string
  initiallyOpen?: boolean
  singleDay?: boolean
  end: string
  onChange: (start: string, end: string) => void
  label: string
  longTerm: string
  prevYear: string
  nextYear: string
  prevMonth: string
  nextMonth: string
}) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(initiallyOpen)
  const [from, setFrom] = useState(start), [until, setUntil] = useState(end)
  const [editing, setEditing] = useState<'start'|'end'>(initiallyOpen ? 'end' : 'start')
  const [month, setMonth] = useState(() => {
    const target = initiallyOpen ? end || start : start
    const base = initiallyOpen && target < dateKey(new Date()) ? new Date() : fromDateKey(target)
    return new Date(base.getFullYear(), base.getMonth(), 1)
  })
  const lang = i18n.language
  const format = (day: string) => fromDateKey(day).toLocaleDateString(lang, { year:'numeric', month:'2-digit', day:'2-digit' })
  const range = singleDay ? format(start) : format(start) + ' – ' + (end ? format(end) : longTerm)
  const weekday = (index: number) => new Date(2024, 0, 1 + index).toLocaleDateString(lang, { weekday: lang.startsWith('zh') ? 'narrow' : 'short' })
  const title = (date: Date) => date.toLocaleDateString(lang, { year: 'numeric', month: 'long' })
  const selectEndpoint = (which: 'start'|'end') => {
    setEditing(which)
    const base = fromDateKey(which === 'end' ? until || from : from)
    setMonth(new Date(base.getFullYear(), base.getMonth(), 1))
  }
  const toggle = (next: boolean) => {
    if (next) {
      setFrom(start); setUntil(end); setEditing('start')
      const base = fromDateKey(start)
      setMonth(new Date(base.getFullYear(), base.getMonth(), 1))
    }
    setOpen(next)
  }
  const inRange = (key: string) => Boolean(until && key >= from && key <= until)
  const disabledDay = (key: string) => key < earliest || (editing === 'end' ? key < from : Boolean(until && until !== from && key > until))
  const pick = (day: Date) => {
    const key = dateKey(day)
    if (disabledDay(key)) return
    if (singleDay) { setFrom(key); return }
    if (editing === 'start') {
      if (until === from) setUntil(key)
      setFrom(key); setEditing('end')
    } else setUntil(key)
  }
  return <Popover open={open} onOpenChange={toggle}>
    <PopoverTrigger type="button" className="schedule-validity-trigger composer-card-field" aria-label={label} aria-describedby="schedule-validity-value" aria-expanded={open} title={range} onClick={()=>{if(!open)toggle(true)}}>
      <span>{label}</span><b id="schedule-validity-value">{range}</b><ScheduleChevron />
    </PopoverTrigger>
    <PopoverContent align="end" side="top" sideOffset={8} className="schedule-validity-panel" aria-label={label}>
      {!singleDay && <div className="schedule-validity-endpoints" role="group" aria-label={label}>
        {(['start','end'] as const).map(which=><button type="button" key={which} data-endpoint={which} aria-pressed={editing===which} onClick={()=>selectEndpoint(which)}>
          <span>{t(which==='start'?'schedule.effectiveDate':'schedule.untilDate')}</span>
          <strong>{which==='start'?format(from):until?format(until):longTerm}</strong>
        </button>)}
      </div>}
      <div className="schedule-validity-months">
        {[0, 1].map(offset => {
          const current = new Date(month.getFullYear(), month.getMonth() + offset, 1)
          const grid = localDay(current, -((current.getDay() + 6) % 7))
          return <section key={offset}>
            <div>
              <button type="button" aria-label={prevYear} onClick={() => setMonth(new Date(month.getFullYear() - 1, month.getMonth(), 1))}>«</button>
              <button type="button" aria-label={prevMonth} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button>
              <strong>{title(current)}</strong>
              <button type="button" aria-label={nextMonth} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button>
              <button type="button" aria-label={nextYear} onClick={() => setMonth(new Date(month.getFullYear() + 1, month.getMonth(), 1))}>»</button>
            </div>
            <div className="schedule-validity-grid">
              {Array.from({ length: 7 }, (_, index) => <small key={index}>{weekday(index)}</small>)}
              {Array.from({ length: 42 }, (_, index) => {
                const day = localDay(grid, index)
                const key = dateKey(day)
                const selected = key === from || key === until
                const ranged = inRange(key) && day.getMonth() === current.getMonth()
                return <button type="button" key={key} data-date={key} aria-label={day.toLocaleDateString(lang,{dateStyle:'full'})} data-other={day.getMonth() !== current.getMonth() || undefined} data-selected={selected || undefined} data-range={ranged || undefined} aria-pressed={selected} disabled={disabledDay(key)} onClick={() => pick(day)}>{day.getDate()}</button>
              })}
            </div>
          </section>
        })}
      </div>
      <footer>
        {until && <button type="button" className="schedule-validity-clear" onClick={() => { setUntil(''); setEditing('end') }}>{t('schedule.setOngoing')}</button>}
        <button type="button" className="schedule-range-apply" onClick={()=>{if (from!==start || until!==end) onChange(from,until); setOpen(false)}}>{t('schedule.confirm')}</button>
      </footer>
    </PopoverContent>
  </Popover>
}
