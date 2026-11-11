/**
 * [INPUT]: 工具调用、父会话任务状态、工具详情组件和共用的执行步骤样式。
 * [OUTPUT]: 子代理步骤摘要、任务状态和可直接展开并随搜索定位揭示的完整调用记录，本地化子代理标题提供独立定位标记，不附技术详情入口，标题与提示统一以空格分隔，提供子会话入口与后台停止操作。
 * [POS]: AssistantMessage 的子代理步骤，按任务记录展示状态，子会话记录交给 SubagentDialog。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, ArrowRight01Icon, StopIcon, Tick02Icon } from '@hugeicons/core-free-icons'
import type { SessionTask } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import { continuedAgentId, describeTool } from '@/entities/tool-call/presentation'
import { useServerLabels } from '@/entities/tool-call/server-labels'
import { useToolSearchOpen } from '@/entities/tool-call/ToolSearchContext'
import { ToolDetails } from '@/entities/tool-call/ToolDetails'
import { notifyError } from '@/shared/notify-error'
import { useSessions, type ViewToolCall } from './store'

// 执行过程里的 Agent 调用，以及唤醒了后台子代理的 SendMessage 调用：状态来自父会话的任务记录，而不是工具调用本身（后台启动即"完成"）；
// 展开后只有这次调用的完整记录，子代理干了什么去它自己的会话里看——行内再摘一遍就是把弹窗抄一份。

export function SubagentStep({ call, running, cwd, sessionId }: { call: ViewToolCall; running: boolean; cwd: string; sessionId?: string }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [open, setOpen] = useToolSearchOpen(expanded, setExpanded, [call.id])
  // Agent 调用按自己的 id 找任务；SendMessage 唤醒的按结果里的 agent id 找回原来那条任务（任务挂在最初的 Agent 调用上）
  const continued = continuedAgentId(call)
  const task = useSessions((s) => {
    const tasks = sessionId ? s.views[sessionId]?.tasks : undefined
    return tasks?.find((item) => item.toolCallId === call.id || item.lastToolCallId === call.id) ?? (continued ? tasks?.find((item) => item.type === 'agent' && item.agentId === continued) : undefined)
  })
  const childId = task?.sessionId
  const showSubagent = useSessions((s) => s.showSubagent)
  const cancel = useSessions((s) => s.cancel)
  const status: SessionTask['status'] = task?.status ?? (call.status === 'failed' ? 'error' : call.status === 'completed' ? 'completed' : running ? 'running' : 'stopped')
  const active = status === 'running'
  const labels = useServerLabels()
  const { summary, fullSummary } = describeTool(call, cwd, labels)
  const hasDetail = call.input !== undefined || call.output !== undefined || open
  // 子会话由弹窗自己按需读取：这里不再预读，运行中的子代理也就不会被整段拉进 store 跟着流
  const actions = childId ? (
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
  ) : null

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="execution-tool subagent-step" data-status={status}>
      <span className="execution-marker" data-status={active ? 'running' : status === 'completed' ? 'completed' : status === 'error' ? 'failed' : 'unfinished'} title={t('tasks.status.' + status)} aria-label={t('tasks.status.' + status)}>
        {active ? <span className="running-node" /> : status === 'completed' ? <HugeiconsIcon icon={Tick02Icon} size={12} strokeWidth={1.8} /> : status === 'error' ? <HugeiconsIcon icon={Alert02Icon} size={12} strokeWidth={1.6} /> : <span className="execution-thought-dot" />}
      </span>
      <CollapsibleTrigger className="execution-tool-trigger" title={[call.name, fullSummary].filter(Boolean).join(' ')}>
        <span className="execution-tool-name" data-search-tool-label={call.id}>{t(continued ? 'tools.actions.agentResume' : task?.background ? 'tools.actions.agentBackground' : 'tools.actions.agent')}</span>
        {summary && <span className="execution-tool-summary">{summary}</span>}
        {task && <span className="subagent-status" data-status={status}>{t('tasks.status.' + status)}</span>}
        <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        {open && (
          <div className="subagent-trace" data-testid="subagent-trace">
            {/* 入口跟在结果卡片的标题行里；卡片还没有内容（调用刚发出）时单独给一行，免得展开是空的 */}
            {hasDetail ? (
              <ToolDetails call={call} cwd={cwd} running={running} sessionId={sessionId} actions={actions} recordOnly />
            ) : (
              actions ?? <div className="subagent-empty">{t(active ? 'tasks.trace.pending' : 'tasks.trace.none')}</div>
            )}
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
