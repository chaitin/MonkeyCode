import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, ArrowRight01Icon, StopIcon, Tick02Icon } from '@hugeicons/core-free-icons'
import type { SessionTask } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { continuedAgentId, describeTool } from '@/entities/tool-call/presentation'
import { ToolDetails } from '@/entities/tool-call/ToolDetails'
import { notifyError } from '@/shared/notify-error'
import { useSessions, type ViewToolCall } from './store'

// 执行过程里的 Agent 调用，以及唤醒了后台子代理的 SendMessage 调用：状态来自父会话的任务记录，而不是工具调用本身（后台启动即"完成"）；
// 展开后是子会话的迷你轨迹——最近几步工具调用和当前活动，不离开父会话就知道子代理在干什么。完整记录在弹窗里。

/** 迷你轨迹最多显示最近这么多步 */
const TRACE_STEPS = 6

export function SubagentStep({ call, running, cwd, sessionId }: { call: ViewToolCall; running: boolean; cwd: string; sessionId?: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  // Agent 调用按自己的 id 找任务；SendMessage 唤醒的按结果里的 agent id 找回原来那条任务（任务挂在最初的 Agent 调用上）
  const continued = continuedAgentId(call)
  const task = useSessions((s) => {
    const tasks = sessionId ? s.views[sessionId]?.tasks : undefined
    return tasks?.find((item) => item.toolCallId === call.id || item.lastToolCallId === call.id) ?? (continued ? tasks?.find((item) => item.type === 'agent' && item.agentId === continued) : undefined)
  })
  const childId = task?.sessionId
  const child = useSessions((s) => (childId ? s.views[childId] : undefined))
  const loaded = Boolean(child)
  const openSession = useSessions((s) => s.open)
  const showSubagent = useSessions((s) => s.showSubagent)
  const cancel = useSessions((s) => s.cancel)
  const status: SessionTask['status'] = task?.status ?? (call.status === 'failed' ? 'error' : call.status === 'completed' ? 'completed' : running ? 'running' : 'stopped')
  const active = status === 'running'
  // 运行中的子代理一直跟着看；结束的只在展开时读一次记录
  useEffect(() => {
    if (!childId || loaded || (!active && !open)) return
    void openSession(childId).catch(() => {})
  }, [childId, loaded, active, open, openSession])
  const { summary, fullSummary } = describeTool(call, cwd)
  const steps = child ? child.messages.filter((m) => m.role === 'assistant').flatMap((m) => m.parts).flatMap((part) => (part.type === 'tool_call' && child.toolCalls[part.toolCallId] ? [child.toolCalls[part.toolCallId]] : [])) : []
  const recent = steps.slice(-TRACE_STEPS)
  const hasDetail = call.input !== undefined || call.output !== undefined

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="execution-tool subagent-step" data-status={status}>
      <span className="execution-marker" data-status={active ? 'running' : status === 'completed' ? 'completed' : status === 'error' ? 'failed' : 'unfinished'} title={t('tasks.status.' + status)} aria-label={t('tasks.status.' + status)}>
        {active ? <Spinner /> : status === 'completed' ? <HugeiconsIcon icon={Tick02Icon} size={12} strokeWidth={1.8} /> : status === 'error' ? <HugeiconsIcon icon={Alert02Icon} size={12} strokeWidth={1.6} /> : <span className="execution-thought-dot" />}
      </span>
      <CollapsibleTrigger className="execution-tool-trigger" title={[call.name, fullSummary].filter(Boolean).join(' · ')}>
        <span className="execution-tool-name">{t(continued ? 'tools.actions.agentResume' : task?.background ? 'tools.actions.agentBackground' : 'tools.actions.agent')}</span>
        {summary && <span className="execution-tool-summary">{summary}</span>}
        {task && <span className="subagent-status" data-status={status}>{t('tasks.status.' + status)}</span>}
        <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        {open && (
          <div className="subagent-trace" data-testid="subagent-trace">
            {childId ? (
              <>
                <div className="subagent-summary">
                  {child ? (
                    <>
                      <span>{t('tasks.trace.calls', { count: steps.length })}</span>
                      {child.files.length > 0 && <span>{t('tasks.trace.files', { count: child.files.length })}</span>}
                    </>
                  ) : (
                    <span>{t('tasks.trace.loading')}</span>
                  )}
                  <span className="subagent-actions">
                    {task?.background && active && (
                      <Button type="button" variant="ghost" size="xs" onClick={() => void cancel(childId).catch((error: unknown) => notifyError(error, t('tasks.stopFailed')))}>
                        <HugeiconsIcon icon={StopIcon} size={12} aria-hidden="true" />
                        {t('tasks.stop')}
                      </Button>
                    )}
                    <Button type="button" variant="link" size="xs" onClick={() => showSubagent(childId)}>
                      {t('tasks.open')}
                    </Button>
                  </span>
                </div>
                {recent.length > 0 && (
                  <ol className="subagent-steps">
                    {recent.map((step) => {
                      const described = describeTool(step, child?.cwd ?? cwd)
                      const stepActive = active && (step.status === 'in_progress' || step.status === 'pending')
                      return (
                        <li key={step.id} className="subagent-trace-step" data-status={step.status}>
                          <span className="execution-marker" aria-hidden="true">
                            {stepActive ? <Spinner /> : step.status === 'failed' ? <HugeiconsIcon icon={Alert02Icon} size={11} strokeWidth={1.6} /> : <HugeiconsIcon icon={Tick02Icon} size={11} strokeWidth={1.8} />}
                          </span>
                          <span className="execution-tool-name">{t('tools.actions.' + described.action)}</span>
                          {described.summary && <span className="execution-tool-summary" data-code={described.code || undefined}>{described.summary}</span>}
                        </li>
                      )
                    })}
                  </ol>
                )}
                {child && recent.length === 0 && <div className="subagent-empty">{t(active ? 'tasks.trace.pending' : 'tasks.trace.none')}</div>}
              </>
            ) : (
              <div className="subagent-empty">{t(active ? 'tasks.trace.pending' : 'tasks.trace.none')}</div>
            )}
            {hasDetail && <ToolDetails call={call} cwd={cwd} running={running} sessionId={sessionId} />}
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
