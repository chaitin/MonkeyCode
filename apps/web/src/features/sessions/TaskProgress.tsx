import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import { Spinner } from '@monkeyai/ui/components/spinner'
import type { ComposerActivity } from './ConversationComposer'
import './session-results.css'

export function TaskProgress({ plan, running, activity }: { plan: { content: string; status: string }[]; running: boolean; activity?: ComposerActivity }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  useEffect(() => setOpen(false), [running])
  const done = plan.filter((step) => step.status === 'completed').length
  const current = plan.find((step) => step.status === 'in_progress')
  const waiting = activity && activity !== 'running'
  const label = waiting
    ? t('composer.activity.' + activity)
    : running
      ? current?.content || t('composer.activity.running')
      : done === plan.length
        ? t('taskProgress.completed')
        : t('taskProgress.title')
  if (!plan.length) return null
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="task-progress" data-completed={!running && !waiting && done === plan.length || undefined}>
      <CollapsibleTrigger className="task-progress-trigger">
        {running && !waiting ? (
          <Spinner className="size-3 shrink-0" />
        ) : done === plan.length && !waiting ? (
          <HugeiconsIcon icon={Tick02Icon} size={13} className="task-progress-done" />
        ) : (
          <span className="task-progress-dot" />
        )}
        <span className="task-progress-label" title={label} role="status">
          {label}
        </span>
        <span className="task-progress-count">{t('taskProgress.count', { done, total: plan.length })}</span>
        <HugeiconsIcon icon={ArrowDown01Icon} size={12} className="task-progress-chevron" data-open={open || undefined} aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        {open && (
          <ol className="task-progress-steps">
            {plan.map((step, index) => (
              <li key={index} data-status={step.status}>
                <span className="task-progress-marker" aria-label={t('taskProgress.status.' + step.status)}>
                  {step.status === 'completed' ? (
                    <HugeiconsIcon icon={Tick02Icon} size={12} />
                  ) : step.status === 'in_progress' && running && !waiting ? (
                    <Spinner className="size-3" />
                  ) : (
                    <span className="task-progress-dot" />
                  )}
                </span>
                <span>{step.content}</span>
              </li>
            ))}
          </ol>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
