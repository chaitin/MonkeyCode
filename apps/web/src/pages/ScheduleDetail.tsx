import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { File01Icon } from '@hugeicons/core-free-icons'
import { Dialog, DialogContent, DialogTitle } from '@monkeyai/ui/components/dialog'
import { dateText, nextRunText, runStatus, type Plan, type Run } from '@/features/schedules/data'
import { labelColorStyle } from '@/features/schedules/label-color'
import { instructionSteps } from '@/features/schedules/instruction-steps'
import './schedule-detail.css'
import { ScheduleDetailAttachments } from './ScheduleDetailAttachments'

// 日期戳只要「11月 / 26」两行，不带「日」这类单位字。
function stampParts(next: number, zone: string) {
  const parts = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', timeZone: zone || undefined }).formatToParts(new Date(next))
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? ''
  return { month: value('month') + '月', day: value('day') }
}

type Props = {
  plan?: Plan
  name?: string
  repeat?: string
  status?: 'active' | 'paused'
  controls?: ReactNode
  toggle?: ReactNode
  lastRun?: Run
  onClose: () => void
}

export function ScheduleDetail({ plan, name, repeat, status, controls, toggle, lastRun, onClose }: Props) {
  const { t, i18n } = useTranslation()
  const next = plan && status === 'active' && plan.next > 0 ? plan.next : 0
  const zone = plan?.zone || ''
  const steps = plan && instructionSteps(plan.prompt, Boolean(plan.originSession))
  const stamp = next ? stampParts(next, zone) : null
  const lastStatus = lastRun?.notStarted && lastRun.status === 'running' ? 'starting'
    : lastRun?.notStarted && lastRun.status === 'failed' ? 'notRun' : lastRun ? runStatus(lastRun) : 'none'
  const rule = plan && [repeat, plan.rule?.startsWith('interval:')
    ? t('schedule.intervalFrom', { date: plan.startDate, clock: plan.clock })
    : !plan.originSession && plan.clock, plan.zone, plan.originSession && t('schedule.fromChat')].filter(Boolean).join(' · ')
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent
      className="schedule-detail-dialog"
      data-plan-color={plan?.color || undefined}
      style={labelColorStyle(plan?.color)}
      showCloseButton={!plan}
      closeLabel={t('common.close')}
      aria-describedby={undefined}
    >
      <header className="sd-head">
        <div className="sd-ident">
          <div className="sd-kicker"><i aria-hidden="true"/>{t('schedule.title')}</div>
          <DialogTitle className="sd-title">{plan?.name ?? name ?? t('schedule.missingPlan')}</DialogTitle>
        </div>
        {controls && <div className="sd-actions">{controls}</div>}
      </header>

      {(plan || name) && <div className="sd-body">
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
                ? <>{t(lastRun.notStarted ? 'schedule.recent' : 'schedule.lastRun')} <b>{t('schedule.' + lastStatus)}</b> <em>· {dateText(lastRun.due, i18n.language, zone || undefined)}</em>
                  {lastStatus === 'notRun' && <> · {t(['schedule.' + (lastRun.detail || lastRun.status), 'schedule.' + lastRun.status])}</>}</>
                : t('schedule.noRunRecord')}
            </p>
          </section>
          <section className="sd-instructions">
            <h2><HugeiconsIcon icon={File01Icon} size={17} aria-hidden="true"/>{t('schedule.prompt')}</h2>
            {steps ? <>
              {steps.lead && <p>{steps.lead}</p>}
              <ol>{steps.items.map((item, i) => <li key={i}>{item}</li>)}</ol>
            </> : <p>{plan.prompt}</p>}
          </section>
          <ScheduleDetailAttachments key={plan.id + ':' + plan.revision} plan={plan}/>
        </> : <p className="sd-archived">{t('schedule.readOnly')}</p>}
      </div>}
    </DialogContent>
  </Dialog>
}
