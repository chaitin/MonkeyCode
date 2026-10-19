import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { HierarchySquare02Icon } from '@hugeicons/core-free-icons'
import type { SessionTask } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { TaskList } from '@/entities/session-task/TaskList'
import { useSessions } from './store'
import './subagent.css'

// 会话页头的“子任务”入口：本会话发起的子代理和后台命令，运行中的数量显示在按钮上，点开是列表弹层。
// 入口文案用中性的“子任务”而不是“子代理”——两类东西共用这一个入口，后台命令在转录里没有别的活状态入口，
// 拆开反而会让运行中的命令彻底看不见。图标用中性的“派生”而不是机器人；弹层里按类型分节。
// 没有任何任务时不显示。展开状态在 store 里，输入框状态行也能打开它。

export function SubagentMenu({ sessionId, tasks }: { sessionId: string; tasks: SessionTask[] }) {
  const { t } = useTranslation()
  const open = useSessions((s) => s.subagentList)
  const setOpen = useSessions((s) => s.showSubagentList)
  const showSubagent = useSessions((s) => s.showSubagent)
  const cancel = useSessions((s) => s.cancel)
  const taskAction = useSessions((s) => s.taskAction)
  const running = tasks.filter((task) => task.status === 'running').length
  if (!tasks.length) return null
  const label = running ? `${t('tasks.title')}, ${t('tasks.runningCount', { count: running })}` : t('tasks.title')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="ghost" size="sm" className="subagent-menu-trigger gap-1.5 text-sm text-muted-foreground" aria-label={label} title={label} data-running={running || undefined} />}>
        <HugeiconsIcon icon={HierarchySquare02Icon} size={16} aria-hidden="true" />
        <span className="session-header-action-label">{t('tasks.title')}</span>
        {running > 0 && <span className="subagent-menu-count" aria-hidden="true">{running}</span>}
      </PopoverTrigger>
      <PopoverContent align="end" className="subagent-menu">
        <TaskList
          tasks={tasks}
          active={open}
          onOpenAgent={(id) => showSubagent(id)}
          onStop={async (task) => {
            if (task.type === 'agent') {
              if (task.sessionId) await cancel(task.sessionId)
            } else await taskAction(sessionId, task.id, 'cancel')
          }}
          loadOutput={async (taskId) => (await taskAction(sessionId, taskId, 'get'))?.output}
        />
      </PopoverContent>
    </Popover>
  )
}
