/**
 * [INPUT]: 依赖已确认的引擎目标快照和页面注入的控制动作。
 * [OUTPUT]: 输入框上沿的目标栏、暂停继续、编辑、清除及可展开的验收详情。
 * [POS]: 纯展示与交互层；不自行调度、猜测完成比例或修改聊天记录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, Delete02Icon, Edit02Icon, PauseIcon, PlayIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import type { SessionGoal, SessionGoalRequest } from '@monkeyai/protocol'
import { notifyError } from '@/shared/notify-error'

export function GoalIcon() {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true"><circle cx="8" cy="8" r="5.6" /><circle cx="8" cy="8" r="2.5" /><path d="M8 8 13.5 2.5M10.5 2.5h3v3" /></svg>
}

export function goalDuration(seconds: number): string {
  const minutes = Math.floor(Math.max(0, seconds) / 60)
  return minutes >= 60 ? Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm' : minutes + 'm'
}

export function GoalPanel({ goal, disabled, onAction }: {
  goal: SessionGoal
  disabled?: boolean
  onAction(action: SessionGoalRequest['action'], objective?: string): Promise<void>
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(goal.objective)
  const [editGeneration, setEditGeneration] = useState(goal.generation)
  const [busy, setBusy] = useState(false)
  if (!goal.is_current && !goal.current_execution_id) return null
  const stopping = Boolean(goal.current_execution_id) && (!goal.is_current || goal.status === 'paused')
  const status = !goal.is_current ? 'ending' : stopping ? 'pausing' : goal.status === 'active' && goal.wait ? 'waiting' : goal.status
  const locked = disabled || busy
  const act = async (action: SessionGoalRequest['action'], objective?: string) => {
    if (locked) return
    setBusy(true)
    try {
      await onAction(action, objective)
      if (action === 'edit') setEditing(false)
    } catch (error) { notifyError(error) }
    finally { setBusy(false) }
  }
  const resumable = goal.is_current && ['paused', 'blocked', 'usage_limited'].includes(goal.status) && !stopping
  return <section className="composer-goal" data-goal-status={status} aria-label={t('goal.label')} aria-busy={busy || undefined}>
    <div className="composer-goal-row">
      <span className="composer-goal-icon"><GoalIcon /></span>
      <button type="button" className="composer-goal-summary" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        <span className="composer-goal-state" role="status">{t('goal.states.' + status)}</span>
        <span className="composer-goal-objective" title={goal.objective}>{goal.objective}</span>
      </button>
      <span className="composer-goal-time" title={t('goal.elapsed')}>{goalDuration(goal.active_seconds)}</span>
      <div className="composer-goal-actions">
        {busy && <Spinner className="size-3.5" />}
        {goal.is_current && <Button type="button" variant="ghost" size="icon-xs" disabled={locked || stopping} aria-label={t('goal.edit')} title={t('goal.edit')} onClick={() => { setText(goal.objective); setEditGeneration(goal.generation); setExpanded(true); setEditing(true) }}><HugeiconsIcon icon={Edit02Icon} size={14} /></Button>}
        {goal.is_current && goal.status === 'active' && <Button type="button" variant="ghost" size="icon-xs" disabled={locked} aria-label={t('goal.pause')} title={t('goal.pause')} onClick={() => void act('pause')}><HugeiconsIcon icon={PauseIcon} size={14} /></Button>}
        {resumable && <Button type="button" variant="ghost" size="icon-xs" disabled={locked} aria-label={t('goal.resume')} title={t('goal.resume')} onClick={() => void act('resume')}><HugeiconsIcon icon={PlayIcon} size={14} /></Button>}
        {goal.is_current && <Button type="button" variant="ghost" size="icon-xs" disabled={locked} aria-label={t('goal.clear')} title={t('goal.clearHint')} onClick={() => void act('clear')}><HugeiconsIcon icon={Delete02Icon} size={14} /></Button>}
        <Button type="button" variant="ghost" size="icon-xs" aria-label={t(expanded ? 'goal.collapse' : 'goal.details')} title={t(expanded ? 'goal.collapse' : 'goal.details')} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}><HugeiconsIcon icon={ArrowDown01Icon} size={14} className={expanded ? 'rotate-180' : undefined} /></Button>
      </div>
    </div>
    {expanded && <div className="composer-goal-details">
      {editing ? <form onSubmit={event => { event.preventDefault(); if (text.trim() && Array.from(text).length <= 4000 && editGeneration === goal.generation) void act('edit', text.trim()) }}>
        <label className="sr-only" htmlFor={'goal-edit-' + goal.goal_id}>{t('goal.edit')}</label>
        <textarea id={'goal-edit-' + goal.goal_id} className="composer-goal-editor" value={text} onChange={event => setText(event.target.value)} disabled={locked} rows={4} autoFocus />
        {editGeneration !== goal.generation && <p role="alert">{t('goal.changed')}</p>}
        <div className="composer-goal-edit-actions"><Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>{t('common.cancel')}</Button><Button type="submit" size="xs" disabled={locked || !text.trim() || Array.from(text).length > 4000 || editGeneration !== goal.generation}>{t('common.save')}</Button></div>
      </form> : <p className="composer-goal-full">{goal.objective}</p>}
      {(goal.wait?.reason || goal.reason) && <p className="composer-goal-reason">{goal.wait?.reason || goal.reason}</p>}
      <div className="composer-goal-usage"><span>{t('goal.turns', { count: goal.auto_turns })}{goal.effective_limits.max_auto_turns ? ' / ' + goal.effective_limits.max_auto_turns : ''}</span><span>{t('goal.tokens', { count: goal.usage.charged_tokens })}{goal.effective_limits.token_budget ? ' / ' + goal.effective_limits.token_budget : ''}</span></div>
      {goal.usage_uncertain && <p className="composer-goal-reason">{t('goal.usageUncertain')}</p>}
      {goal.status === 'budget_limited' && <p className="composer-goal-reason">{t('goal.limitReached')}</p>}
      {goal.acceptance_requirements?.length ? <ul>{goal.acceptance_requirements.map((item, index) => <li key={index}>{item}</li>)}</ul> : null}
      {goal.requirements_evidence?.map((item, index) => <div key={index} className="composer-goal-evidence"><strong>{item.requirement}</strong><p>{item.result}</p>{item.evidence_refs?.map(ref => <span key={ref}>{ref}</span>)}</div>)}
      {goal.final_response && <p className="composer-goal-full">{goal.final_response}</p>}
      <p className="composer-goal-hint">{t('goal.permissionHint')}</p>
    </div>}
  </section>
}
