/**
 * [INPUT]: 读取本计划的执行记录、当前选中轮次、计划时区和窗口语言。
 * [OUTPUT]: 提供 ScheduleRunPicker，展开历史并打开用户选中的运行。
 * [POS]: 结果会话页头的运行切换入口；按原定时刻倒序，失败时可重读列表。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, Clock01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { dateText, type Run } from '@/features/schedules/data'
import { runStatus, runStatusKey } from '@/features/schedules/run-status'
import './schedule-run-picker.css'

interface Props {
  runs?: Run[]
  selected: string | null
  zone?: string
  error?: boolean
  onRetry(): void
  onSelect(run: Run): void
  onDetails(): void
}

export function ScheduleRunPicker({runs, selected, zone, error, onRetry, onSelect, onDetails}: Props) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const ordered = [...(runs ?? [])].sort((a, b) => b.due - a.due || b.started - a.started)
  const recent = !error && ordered[0] && runStatus(ordered[0])
  const badge = recent === 'error' || recent === 'interrupted' ? recent : null
  const title = t('schedule.history')
  const label = badge ? [title, t('schedule.recent'), t(runStatusKey(badge))].join(' · ') : title
  function choose(action: () => void) { setOpen(false); action() }
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger render={<Button variant="ghost" size="sm" className="gap-1.5 text-sm text-muted-foreground" aria-label={label} title={label} />}>
      <HugeiconsIcon icon={Clock01Icon} size={16} aria-hidden="true" />
      <span className="session-header-action-label">{title}</span>
      {badge && <span className={'rounded px-1.5 py-0.5 text-xs leading-none ' + (badge === 'error' ? 'bg-destructive/10 text-destructive' : 'bg-muted text-muted-foreground')}>{t(runStatusKey(badge))}</span>}
    </PopoverTrigger>
    <PopoverContent align="end" initialFocus={type => type === 'keyboard'} className="run-picker">
      <div className="run-picker-heading">
        <PopoverTitle>{t('schedule.recentRuns')}</PopoverTitle>
        <button type="button" onClick={() => choose(onDetails)}>{t('schedule.planDetail')}<HugeiconsIcon icon={ArrowRight01Icon} size={12} aria-hidden="true" /></button>
      </div>
      {error ? <div className="run-picker-message">{t('schedule.failedRead')} <button type="button" className="underline" onClick={onRetry}>{t('schedule.refresh')}</button></div>
        : !ordered.length ? <p role="status" className="run-picker-message">{t(runs ? 'schedule.historyEmpty' : 'schedule.loading')}</p>
        : <div className="run-picker-list">
          {ordered.map(run => {
            const status = runStatus(run), active = selected === run.id
            return <button type="button" key={run.id} className="run-picker-row" aria-current={active || undefined} onClick={() => choose(() => onSelect(run))}>
              <HugeiconsIcon className="run-picker-clock" icon={Clock01Icon} size={14} aria-hidden="true" />
              <span className="run-picker-copy">
                <time dateTime={new Date(run.due).toISOString()}>{dateText(run.due, i18n.language, zone || undefined, 'short')}</time>
                <span className="run-picker-meta">{status && <span data-status={status}>{t(runStatusKey(status))}</span>}<span>{t(run.manual ? 'schedule.manual' : 'schedule.scheduled')}</span></span>
              </span>
              <span className="run-picker-action">{t('schedule.open')}</span>
            </button>
          })}
        </div>}
    </PopoverContent>
  </Popover>
}
