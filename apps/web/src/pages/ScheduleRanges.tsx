import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { dateKey, fromDateKey, localDay } from './ScheduleWeek'
import { ScheduleChevron } from './ScheduleChevron'

const twoDigits = (n: number) => String(n).padStart(2, '0')
function readClock(text: string) {
  const match = /^(\d{1,2}):?(\d{2})$/.exec(text.trim())
  return match && +match[1]! < 24 && +match[2]! < 60 ? twoDigits(+match[1]!) + ':' + match[2] : ''
}

function ClockColumn({ label, count, value, onPick }: { label: string; count: number; value: number; onPick: (n: number) => void }) {
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = list.current, selected = el?.children[value] as HTMLElement | undefined
    if (el && selected) el.scrollTop = selected.offsetTop - (el.clientHeight - selected.offsetHeight) / 2
  }, [value])
  return <div className="schedule-clock-column"><span>{label}</span>
    <div role="radiogroup" aria-label={label} ref={list}>
      {Array.from({length:count}, (_, n) => <button key={n} type="button" role="radio" aria-checked={n===value} tabIndex={n===value ? 0 : -1}
        onClick={()=>onPick(n)} onKeyDown={e=>{
          const next = e.key==='ArrowDown' || e.key==='ArrowRight' ? (n+1)%count : e.key==='ArrowUp' || e.key==='ArrowLeft' ? (n+count-1)%count : e.key==='Home' ? 0 : e.key==='End' ? count-1 : null
          if(next===null) return
          e.preventDefault(); onPick(next); (list.current?.children[next] as HTMLElement | undefined)?.focus({preventScroll:true})
        }}>{twoDigits(n)}</button>)}
    </div>
  </div>
}

export function StartTimePicker({ start, onChange }: {
  start: string; onChange: (start: string) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [from, setFrom] = useState(start)
  const panel = useRef<HTMLDivElement>(null)
  const toggle = (next: boolean) => {
    if (next) setFrom(start)
    setOpen(next)
  }
  const startValue = readClock(from), selectedClock = startValue || '00:00'
  const badFormat = Boolean(from && !startValue)
  const confirm = () => {
    if (!startValue) return
    onChange(startValue); toggle(false)
  }
  return <Popover open={open} onOpenChange={toggle}>
    <PopoverTrigger type="button" className="schedule-time-trigger composer-card-field" aria-label={t('schedule.startTime')} aria-describedby="schedule-time-value" title={start} onClick={() => { if (!open) toggle(true) }}>
      <span>{t('schedule.startTime')}</span><b id="schedule-time-value">{start}</b><ScheduleChevron />
    </PopoverTrigger>
    <PopoverContent ref={panel} tabIndex={-1} initialFocus={panel} align="start" side="top" sideOffset={8} className="schedule-validity-panel schedule-time-range-panel" aria-label={t('schedule.startTime')}>
      <label className="schedule-start-time-input">
        <span>{t('schedule.startTime')}</span>
        <input type="text" inputMode="numeric" autoComplete="off" maxLength={5} placeholder="HH:MM"
          value={from} aria-invalid={badFormat} onFocus={e=>e.currentTarget.select()} onChange={e=>setFrom(e.target.value)}
          onBlur={()=>{if(startValue) setFrom(startValue)}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault(); confirm()}}}/>
      </label>
      <div className="schedule-clock-columns">
        <ClockColumn label={t('schedule.hours')} count={24} value={+selectedClock.slice(0,2)} onPick={n=>setFrom(twoDigits(n)+selectedClock.slice(2))}/>
        <ClockColumn label={t('schedule.minutes')} count={60} value={+selectedClock.slice(3)} onPick={n=>setFrom(selectedClock.slice(0,3)+twoDigits(n))}/>
      </div>
      {badFormat && <p role="alert">{t('schedule.clockFormatHint')}</p>}
      <footer>
        <button type="button" className="schedule-range-apply" disabled={!startValue} onClick={confirm}>{t('schedule.confirm')}</button>
      </footer>
    </PopoverContent>
  </Popover>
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
