/**
 * [INPUT]: 依赖已确认的引擎目标快照和页面注入的控制动作。
 * [OUTPUT]: 位于输入框背后、较窄且叠接的目标背板与暂停继续、编辑、清除及可展开的验收详情；头部目标摘要始终单行省略，完整目标正文显示在下方展开区；展开输入框后控制仍可见；编辑时只显示共享输入组件，不重复摘要或叠加原生焦点外框；编辑结束恢复原展开状态，所有状态在摘要同一行保留耗时和紧凑 Token 用量，不完整计量保留提示及完整数值；所有目标均可点击摘要或箭头展开收起，没有验收结果时展开只显示完整目标正文及已有的停止等待说明；停止或等待说明与验收详情共用一个开关，默认收起，继续入口留在摘要行，阻塞不冒称需要用户输入；验收记录只用一层折叠，不展示续跑次数；不足一分钟显示秒数，活动目标每秒刷新耗时，停止后以引擎快照为准。
 * [POS]: 纯展示与交互层；不自行调度、猜测完成比例或修改聊天记录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, Delete02Icon, Edit02Icon, PauseIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { Spinner } from '@monkeyai/ui/components/spinner'
import type { SessionGoal, SessionGoalRequest } from '@monkeyai/protocol'
import { notifyError } from '@/shared/notify-error'

export function GoalIcon() {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true"><circle cx="8" cy="8" r="5.6" /><circle cx="8" cy="8" r="2.5" /><path d="M8 8 13.5 2.5M10.5 2.5h3v3" /></svg>
}

export function goalDuration(seconds: number): string {
  const elapsed = Math.floor(Math.max(0, seconds))
  if (elapsed < 60) return elapsed + 's'
  const minutes = Math.floor(elapsed / 60)
  return minutes >= 60 ? Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm' : minutes + 'm'
}

const tokenFormat = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const stopReasonCodes = new Set(['usage_unknown', 'runtime_error', 'empty_response', 'execution_failure', 'permission_denied', 'unsupported_capability', 'provider_usage_limit', 'token_budget', 'auto_turn_budget', 'active_time_budget', 'user_paused', 'interrupted', 'resume_confirmation', 'interrupted_unknown', 'handoff_recovery_confirmation'])

function GoalElapsed({ goal }: { goal: SessionGoal }) {
  const [seconds, setSeconds] = useState(goal.active_seconds)
  const running = goal.is_current && goal.status === 'active'
  useEffect(() => {
    setSeconds(goal.active_seconds)
    if (!running) return
    // 引擎快照之间只补展示时钟，不把本地估算写回累计用时。
    const started = Date.now()
    const timer = setInterval(() => setSeconds(goal.active_seconds + Math.floor(Math.max(0, Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [goal.goal_id, goal.generation, goal.active_seconds, running])
  return goalDuration(seconds)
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
  const hasReport = Boolean(goal.requirements_evidence?.length || goal.final_response)
  const budget = goal.effective_limits.token_budget
  const tokenLabel = goal.usage_uncertain ? goal.usage.charged_tokens > 0 ? 'goal.tokensPartial' : 'goal.tokensUnknown' : 'goal.tokens'
  const hasNotice = goal.is_current && !stopping && (Boolean(goal.wait) || ['paused', 'blocked', 'usage_limited', 'budget_limited'].includes(goal.status))
  const detailsVisible = editing || expanded
  const showNotice = !editing && hasNotice && expanded
  const reason = goal.wait?.reason || (goal.reason_code && stopReasonCodes.has(goal.reason_code)
    ? t('goal.stopReasons.' + goal.reason_code)
    : goal.reason || (hasNotice ? t('goal.stopReasons.' + goal.status) : undefined))
  const nextStep = goal.wait ? 'waiting'
    : goal.status === 'budget_limited' ? 'budget_limited'
      : ['usage_unknown', 'interrupted_unknown'].includes(goal.reason_code || '') ? 'inspect'
        : goal.reason_code === 'permission_denied' ? 'permission'
          : goal.reason_code === 'unsupported_capability' ? 'capability'
            : goal.status === 'usage_limited' ? 'usage_limited'
              : goal.status === 'paused' ? 'paused'
                : ['runtime_error', 'empty_response', 'execution_failure'].includes(goal.reason_code || '') ? 'retry' : 'blocked'
  const summary = <>
    <span className="composer-goal-state" role="status" title={reason} aria-label={reason ? t('goal.states.' + status) + ': ' + reason : undefined}>{t(editing ? 'goal.edit' : 'goal.states.' + status)}</span>
    {!editing && <span className="composer-goal-objective" title={goal.objective}>{goal.objective}</span>}
  </>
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
      <button type="button" className="composer-goal-summary" disabled={editing} aria-expanded={detailsVisible} onClick={() => setExpanded(value => !value)}>{summary}</button>
      <div className="composer-goal-controls">
        {!editing && <span className="composer-goal-time">
          <span className="composer-goal-elapsed" title={t('goal.elapsed')}><GoalElapsed goal={goal} /></span>
          <span className="composer-goal-tokens" title={t('goal.tokenUsage') + ': ' + t(tokenLabel, { count: goal.usage.charged_tokens }) + (!goal.usage_uncertain && budget && goal.status !== 'complete' ? ' / ' + budget : '')}>
            {goal.usage_uncertain ? t('goal.tokensUnknown')
              : budget && goal.status !== 'complete'
                ? t('goal.tokenBudget', { used: tokenFormat.format(goal.usage.charged_tokens), budget: tokenFormat.format(budget) })
                : t('goal.tokensCompact', { value: tokenFormat.format(goal.usage.charged_tokens) })}
          </span>
        </span>}
        <div className="composer-goal-actions">
          {busy && <Spinner className="size-3.5" />}
          {goal.is_current && <Button type="button" variant="ghost" size="icon-xs" disabled={locked || stopping || editing} aria-label={t('goal.edit')} title={t('goal.edit')} onClick={() => { setText(goal.objective); setEditGeneration(goal.generation); setEditing(true) }}><HugeiconsIcon icon={Edit02Icon} size={14} /></Button>}
          {goal.is_current && goal.status === 'active' && <Button type="button" variant="ghost" size="icon-xs" disabled={locked} aria-label={t('goal.pause')} title={t('goal.pause')} onClick={() => void act('pause')}><HugeiconsIcon icon={PauseIcon} size={14} /></Button>}
          {goal.is_current && <Button type="button" variant="ghost" size="icon-xs" disabled={locked} aria-label={t('goal.clear')} title={t('goal.clearHint')} onClick={() => void act('clear')}><HugeiconsIcon icon={Delete02Icon} size={14} /></Button>}
          {!editing && resumable && <Button type="button" className="composer-goal-resume" variant="outline" size="xs" disabled={locked} onClick={() => void act('resume')}>{t('goal.resume')}</Button>}
          <Button type="button" variant="ghost" size="icon-xs" disabled={editing} aria-label={t(detailsVisible ? 'goal.collapse' : 'goal.details')} title={t(detailsVisible ? 'goal.collapse' : 'goal.details')} aria-expanded={detailsVisible} onClick={() => setExpanded(value => !value)}><HugeiconsIcon icon={ArrowDown01Icon} size={14} className={detailsVisible ? 'rotate-180' : undefined} /></Button>
        </div>
      </div>
    </div>
    {showNotice && <div className="composer-goal-notice" role="status">
      <div className="composer-goal-notice-text">
        <p className="composer-goal-reason" tabIndex={reason && reason.length > 250 ? 0 : undefined}><strong>{t(goal.wait ? 'goal.waitReason' : 'goal.stopReason')}</strong>{reason}</p>
        {goal.usage_uncertain && resumable && goal.reason_code !== 'usage_unknown' && <p>{t('goal.usageUncertain')}</p>}
        <p className="composer-goal-next-step"><strong>{t('goal.nextStep')}</strong>{t('goal.nextSteps.' + nextStep)}</p>
      </div>
    </div>}
    {detailsVisible && <div className="composer-goal-details" tabIndex={!editing && goal.objective.length > 250 ? 0 : undefined}>
      {editing && <form onSubmit={event => { event.preventDefault(); if (text.trim() && Array.from(text).length <= 4000 && editGeneration === goal.generation) void act('edit', text.trim()) }}>
        <label className="sr-only" htmlFor={'goal-edit-' + goal.goal_id}>{t('goal.edit')}</label>
        <Textarea id={'goal-edit-' + goal.goal_id} className="composer-goal-editor focus-visible:ring-1 focus-visible:ring-ring/20" value={text} onChange={event => setText(event.target.value)} disabled={locked} rows={2} autoFocus />
        {editGeneration !== goal.generation && <p role="alert">{t('goal.changed')}</p>}
        <div className="composer-goal-edit-actions"><Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>{t('common.cancel')}</Button><Button type="submit" size="xs" disabled={locked || !text.trim() || Array.from(text).length > 4000 || editGeneration !== goal.generation}>{t('common.save')}</Button></div>
      </form>}
      {!editing && <>
        <p className="composer-goal-full composer-goal-objective-full">{goal.objective}</p>
        {!hasNotice && reason && <p className="composer-goal-reason">{reason}</p>}
        {hasReport && <div className="composer-goal-report" aria-label={t('goal.report')}>
          {goal.acceptance_requirements?.length ? <ul>{goal.acceptance_requirements.map((item, index) => <li key={index}>{item}</li>)}</ul> : null}
          {goal.requirements_evidence?.map((item, index) => <div key={index} className="composer-goal-evidence"><strong>{item.requirement}</strong><p>{item.result}</p>{item.evidence_refs?.map(ref => <span key={ref}>{ref}</span>)}</div>)}
          {goal.final_response && <p className="composer-goal-full">{goal.final_response}</p>}
          <p className="composer-goal-hint">{t('goal.permissionHint')}</p>
        </div>}
      </>}
    </div>}
  </section>
}
