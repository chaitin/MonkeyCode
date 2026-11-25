import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { File01Icon } from '@hugeicons/core-free-icons'
import { Dialog, DialogContent, DialogTitle } from '@monkeyai/ui/components/dialog'
import { dateText, nextRunText, runStatus, type Plan, type Run } from '@/features/schedules/data'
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
  lastRun?: Run
  onClose: () => void
}

export function ScheduleDetail({ plan, name, repeat, status, controls, toggle, outcome, lastRun, onClose }: Props) {
  const { t, i18n } = useTranslation()
  const next = plan && status === 'active' && plan.next > 0 ? plan.next : 0
  const zone = plan?.zone || ''
  const stamp = next ? {
    month: new Date(next).toLocaleString(i18n.language, { month: 'short', timeZone: zone || undefined }),
    day: new Date(next).toLocaleString(i18n.language, { day: 'numeric', timeZone: zone || undefined }),
  } : null
  const lastStatus = lastRun ? runStatus(lastRun) : 'none'
  const rule = plan && [repeat, plan.rule?.startsWith('interval:')
    ? t('schedule.intervalFrom', { date: plan.startDate, clock: plan.clock })
    : plan.clock, plan.zone].filter(Boolean).join(' · ')
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent
      className="schedule-detail-dialog"
      data-plan-color={plan?.color || undefined}
      style={labelColorStyle(plan?.color)}
      showCloseButton={false}
      aria-describedby={undefined}
    >
      <header className="sd-head">
        <div className="sd-ident">
          <div className="sd-kicker"><i aria-hidden="true"/>{t('schedule.title')}</div>
          <DialogTitle className="sd-title">{plan?.name ?? name ?? t('schedule.loading')}</DialogTitle>
        </div>
        {controls && <div className="sd-actions">{controls}</div>}
      </header>

      <div className="sd-body">
        {plan ? <>
          <section className="sd-plan" aria-label={t('schedule.timing')}>
            <div className="sd-plan-top">
              <div className="sd-next">
                {stamp && <span className="sd-date-stamp" aria-hidden="true"><span>{stamp.month}</span><strong>{stamp.day}</strong></span>}
                <div className="sd-next-text">
                  <small>{t('schedule.next')}</small>
                  <strong>{next ? nextRunText(next, i18n.language, zone) : t('schedule.noNext')}</strong>
                  <p>{rule}</p>
                </div>
              </div>
              <div className="sd-status" data-state={status}>
                <span>{t('schedule.' + (status === 'active' ? 'enabledStatus' : status))}</span>{toggle}
              </div>
            </div>
            <p className="sd-last-run" data-status={lastStatus}>
              <i aria-hidden="true"/>
              {lastRun
                ? <>{t('schedule.lastRun')} <b>{t('schedule.' + lastStatus)}</b> <em>· {dateText(lastRun.due, i18n.language, zone || undefined)}</em></>
                : t('schedule.noRunRecord')}
            </p>
          </section>
          {outcome}
          <section className="sd-instructions">
            <h2><HugeiconsIcon icon={File01Icon} size={17} aria-hidden="true"/>{t('schedule.prompt')}</h2>
            <p>{plan.prompt}</p>
          </section>
          <ScheduleDetailAttachments key={plan.id + ':' + plan.revision} plan={plan}/>
        </> : <p className="sd-archived">{name ? t('schedule.readOnly') : t('schedule.loading')}</p>}
      </div>
    </DialogContent>
  </Dialog>
}
