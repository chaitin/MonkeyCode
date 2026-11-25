import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Clock01Icon, File01Icon } from '@hugeicons/core-free-icons'
import type { Plan } from '@/features/schedules/data'
import { labelColorStyle } from '@/features/schedules/label-color'
import './schedule-detail.css'
import { ScheduleDetailAttachments } from './ScheduleDetailAttachments'

type Props = {
  plan?: Plan
  name?: string
  repeat?: string
  status?: 'active' | 'paused'
  controls?: ReactNode
  toggle?: ReactNode
  outcome?: ReactNode
  records?: ReactNode
}

export function ScheduleDetail({ plan, name, repeat, status, controls, toggle, outcome, records }: Props) {
  const { t, i18n } = useTranslation()
  const next = plan && status === 'active' && plan.next > 0 ? new Date(plan.next) : null
  const format = (options: Intl.DateTimeFormatOptions) => next?.toLocaleString(i18n.language, {
    ...options, timeZone: plan?.zone || undefined,
  })
  return <article className="schedule-plan-detail" data-plan-color={plan?.color || undefined} style={labelColorStyle(plan?.color)}>
    <header className="sd-heading">
      <h1 className="sd-title">{plan?.name ?? name ?? t('schedule.readOnly')}</h1>
      {controls && <div className="sd-actions">{controls}</div>}
    </header>

    <div className="sd-body" data-with-plan={plan ? '' : undefined}>
    {plan ? <div className="sd-plan">
      <section className="sd-timing" aria-label={t('schedule.timing')}>
        <div className="sd-summary">
          <p className="sd-next">{next ? <>
            <span>{t('schedule.next')}</span>
            <time dateTime={next.toISOString()}>{format({year:'numeric', month:'short', day:'numeric', weekday:'short', hour:'2-digit', minute:'2-digit', hourCycle:'h23'})}</time>
          </> : t('schedule.noNext')}</p>
          <p className="sd-rule">
            <span>{repeat} {plan.rule?.startsWith('interval:') ? t('schedule.intervalFrom', {date:plan.startDate, clock:plan.clock}) : plan.clock}</span>
            {plan.zone && <><span aria-hidden="true">·</span><span>{plan.zone}</span></>}
          </p>
        </div>
        <div className="sd-status" data-state={status}><span>{t('schedule.' + (status === 'active' ? 'enabledStatus' : status))}</span>{toggle}</div>
      </section>
      <section className="sd-instructions">
        <h2><HugeiconsIcon icon={File01Icon} size={17} aria-hidden="true"/>{t('schedule.prompt')}</h2>
        <p>{plan.prompt}</p>
      </section>
      <ScheduleDetailAttachments key={plan.id + ':' + plan.revision} plan={plan}/>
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
