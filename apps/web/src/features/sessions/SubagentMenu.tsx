/**
 * [INPUT]: 依赖本会话的任务清单、补读状态和会话操作。
 * [OUTPUT]: 提供子任务浮层；补读期间显示进度或重试，清单就绪后开放任务操作。
 * [POS]: 页头和输入框共用的任务详情入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { HierarchySquare02Icon } from '@hugeicons/core-free-icons'
import type { SessionTask } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { TaskList } from '@/entities/session-task/TaskList'
import { friendlyError } from '@/shared/errors'
import { useSessions } from './store'
import './subagent.css'

export function SubagentMenu({ sessionId, tasks, pending, error }: { sessionId: string; tasks: SessionTask[]; pending?: boolean; error?: string }) {
  const { t } = useTranslation()
  const open = useSessions((s) => s.subagentList)
  const setOpen = useSessions((s) => s.showSubagentList)
  const showSubagent = useSessions((s) => s.showSubagent)
  const cancel = useSessions((s) => s.cancel)
  const taskAction = useSessions((s) => s.taskAction)
  const showLatest = useSessions((s) => s.showLatest)
  const running = pending ? 0 : tasks.filter((task) => task.status === 'running').length
  if (!pending && !tasks.length) return null
  const label = running ? `${t('tasks.title')}, ${t('tasks.runningCount', { count: running })}` : t('tasks.title')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="ghost" size="sm" className="subagent-menu-trigger gap-1.5 text-sm text-muted-foreground" aria-label={label} title={label} data-running={running || undefined} />}>
        <HugeiconsIcon icon={HierarchySquare02Icon} size={16} aria-hidden="true" />
        <span className="session-header-action-label">{t('tasks.title')}</span>
        {running > 0 && <span className="subagent-menu-count" aria-hidden="true">{running}</span>}
      </PopoverTrigger>
      <PopoverContent align="end" className="subagent-menu">
        {pending ? <div className="p-3 text-sm text-muted-foreground" role="status">
          {error ? <>{friendlyError(error, t)} <Button size="xs" variant="link" onClick={() => void showLatest(sessionId)}>{t('session.retry')}</Button></> : t('session.loading')}
        </div> : <TaskList
          tasks={tasks}
          active={open}
          onOpenAgent={(id) => showSubagent(id)}
          onStop={async (task) => {
            if (task.type === 'agent') {
              if (task.sessionId) await cancel(task.sessionId)
            } else await taskAction(sessionId, task.id, 'cancel')
          }}
          loadOutput={async (taskId) => (await taskAction(sessionId, taskId, 'get'))?.output}
        />}
      </PopoverContent>
    </Popover>
  )
}
