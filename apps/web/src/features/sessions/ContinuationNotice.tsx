import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { HierarchySquare02Icon, Robot01Icon, TerminalIcon } from '@hugeicons/core-free-icons'
import type { NotificationTask } from '@monkeyai/protocol'

const STATUSES = new Set(['completed', 'error', 'stopped', 'matched'])

/**
 * 后台任务回报或用户停止：复用居中分隔线，用户停止不宣称自动续跑。
 * 写清是哪个后台命令或子代理有了什么变化；一次唤醒带多条回报时只给数量，明细在悬停提示和执行过程里。
 * 旧记录没有 tasks，退回笼统的说法。
 */
export function ContinuationNotice({ tasks = [], stoppedByUser = false }: { tasks?: NotificationTask[]; stoppedByUser?: boolean }) {
  const { t } = useTranslation()
  // 同一任务可能在一批里先就绪再结束，只留最后一条
  const latest = [...new Map(tasks.map((task) => [task.type + ':' + task.subject, task])).values()]
  const types = new Set(latest.map((task) => task.type))
  const type = types.size === 1 ? latest[0].type : 'mixed'
  const status = (task: NotificationTask) => t('session.continuation.status.' + (stoppedByUser ? 'userStopped' : STATUSES.has(task.status) ? task.status : 'other'))
  const describe = (task: NotificationTask) =>
    task.subject
      ? t('session.continuation.task', { kind: t('session.continuation.kind.' + task.type), subject: task.subject, status: status(task) })
      : t('session.continuation.unnamed', { kind: t('session.continuation.kind.' + task.type), status: status(task) })
  const label =
    stoppedByUser ? latest.map(describe).join('；')
    : latest.length === 0 ? t('session.backgroundContinuation')
    : latest.length === 1 ? t('session.continuation.one', { task: describe(latest[0]) })
    : t('session.continuation.many', { count: latest.length, kinds: t('session.continuation.kinds.' + type) })
  const icon = type === 'process' ? TerminalIcon : type === 'agent' ? Robot01Icon : HierarchySquare02Icon
  return (
    <div className="message-origin" role="note" title={[...latest.map(describe), t(stoppedByUser ? 'session.taskStoppedHint' : 'session.backgroundHint')].join('\n')}>
      <HugeiconsIcon icon={icon} size={12} strokeWidth={1.7} aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
}
