import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Calendar03Icon, Clock01Icon, File01Icon } from '@hugeicons/core-free-icons'
import type { Plan } from '@/features/schedules/data'
import { labelColorStyle } from '@/features/schedules/label-color'
import './schedule-detail.css'

type Props = {
  plan?: Plan
  name?: string
  repeat?: string
  status?: 'active' | 'paused' | 'ended'
  controls?: ReactNode
  toggle?: ReactNode
  outcome?: ReactNode
  records?: ReactNode
}

export function ScheduleDetail({ plan, name, repeat, status, controls, toggle, outcome, records }: Props) {
  const { t, i18n } = useTranslation()
  const next = plan && status === 'active' ? new Date(plan.next) : null
  const format = (options: Intl.DateTimeFormatOptions) => next?.toLocaleString(i18n.language, {
    ...options, timeZone: plan?.zone || undefined,
  })
  return <article className="schedule-plan-detail" data-plan-color={plan?.color || undefined} style={labelColorStyle(plan?.color)}>
    <header className="sd-heading">
      <div className="sd-title">
        <p className="sd-kicker"><HugeiconsIcon icon={Clock01Icon} size={15} aria-hidden="true"/>{t('schedule.title')}</p>
        <h1>{plan?.name ?? name ?? t('schedule.readOnly')}</h1>
      </div>
      {controls && <div className="sd-actions">{controls}</div>}
    </header>

    <div className="sd-body" data-with-plan={plan ? '' : undefined}>
    {plan ? <div className="sd-plan">
      <section className="sd-timing" aria-label={t('schedule.timing')}>
        <div className="sd-next">
          <div className="sd-date-stamp" aria-hidden="true">
            {next ? <><span>{format({month: 'short'})}</span><strong>{format({day: '2-digit'})?.replace(/日$/, '')}</strong></> : <HugeiconsIcon icon={Calendar03Icon} size={27}/>}
          </div>
          <div>
            <h2>{t('schedule.next')}</h2>
            {next ? <time dateTime={next.toISOString()}>
              <strong>{format({hour:'2-digit', minute:'2-digit', hourCycle:'h23'})}</strong>
              <span>{format({year:'numeric', month:'short', day:'numeric', weekday:'short'})}</span>
            </time> : <p className="sd-no-next">{t('schedule.noNext')}</p>}
          </div>
        </div>
        <div className="sd-rule">
          <div className="sd-rule-top"><h2>{t('schedule.timing')}</h2>
            <div className="sd-status" data-state={status}><span>{t('schedule.' + (status === 'active' ? 'enabledStatus' : status))}</span>{toggle}</div>
          </div>
          <p>{repeat} {plan.rule?.startsWith('interval:') ? t('schedule.intervalFrom', {date:plan.startDate, clock:plan.clock}) : plan.clock}</p>
          {plan.zone && <small>{t('schedule.timeZone')} · {plan.zone}</small>}
        </div>
      </section>
      <section className="sd-instructions">
        <h2><HugeiconsIcon icon={File01Icon} size={17} aria-hidden="true"/>{t('schedule.prompt')}</h2>
        <p>{plan.prompt}</p>
      </section>
    </div> : name && <p className="sd-archived">{t('schedule.readOnly')}</p>}

    <section className="sd-history">
      <h2>{t('schedule.history')}</h2>
      {outcome}
      {records || <div className="sd-empty">
        <span className="sd-empty-icon" aria-hidden="true"><HugeiconsIcon icon={Clock01Icon} size={23}/></span>
        <div><strong>{t('schedule.historyEmpty')}</strong>{plan && <p>{t('schedule.historyEmptyHint')}</p>}</div>
      </div>}
    </section>
    </div>
  </article>
}
