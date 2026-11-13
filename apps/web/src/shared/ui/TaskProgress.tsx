/**
 * [INPUT]: 依赖计划步骤、运行状态、翻译与共享折叠控件。
 * [OUTPUT]: 提供任务进度标题、完成计数与可折叠步骤列表。
 * [POS]: 共享计划展示组件；步骤选择交给调用方，不持有任务执行状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import './task-progress.css'

export function TaskProgress({ plan, running, activity, title, onSelectStep, children }: { plan: { content: string; status: string }[]; running: boolean; activity?: string; title?: string; onSelectStep?: (index: number) => void; children?: ReactNode }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  useEffect(() => setOpen(false), [running])
  const done = plan.filter(step => step.status === 'completed').length
  const current = plan.find(step => step.status === 'in_progress')
  const waiting = activity && activity !== 'running'
  // 运行中标题行只放文字（动的是回复末尾的活动行）；展开的步骤里正在做的那一步用执行过程同款的静态节点
  const live = running && !waiting
  const label = title ?? (waiting ? t('composer.activity.' + activity) : running ? current?.content || t('composer.activity.running') : done === plan.length ? t('taskProgress.completed') : t('taskProgress.title'))
  if (!plan.length) return null
  return <Collapsible open={open} onOpenChange={setOpen} className="task-progress" data-completed={!running && !waiting && done === plan.length || undefined}>
    <CollapsibleTrigger className="task-progress-trigger">
      {live ? null : done === plan.length && !waiting ? <HugeiconsIcon icon={Tick02Icon} size={13} className="task-progress-done" /> : <span className="task-progress-dot" />}
      <span className="task-progress-label" title={label} role="status">{label}</span>
      <span className="task-progress-count">{t('taskProgress.count', { done, total: plan.length })}</span>
      <HugeiconsIcon icon={ArrowDown01Icon} size={12} className="task-progress-chevron" data-open={open || undefined} aria-hidden="true" />
    </CollapsibleTrigger>
    <CollapsibleContent>{open && <div><ol className="task-progress-steps">{plan.map((step, index) => <li key={index} data-status={step.status}>
      <span className="task-progress-marker" aria-label={t('taskProgress.status.' + step.status)}>{step.status === 'completed' ? <HugeiconsIcon icon={Tick02Icon} size={12} /> : step.status === 'in_progress' && live ? <span className="running-node" /> : <span className="task-progress-dot" />}</span>
      {onSelectStep ? <button type="button" className="task-progress-step-link" onClick={() => onSelectStep(index)}>{step.content}</button> : <span>{step.content}</span>}
    </li>)}</ol>{children}</div>}</CollapsibleContent>
  </Collapsible>
}
