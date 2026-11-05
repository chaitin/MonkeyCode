/**
 * [INPUT]: 依赖任务中已确认的用户停止记录及当前历史区间。
 * [OUTPUT]: 按消息位置分组用户停止提示；不把普通停止状态冒充用户操作。
 * [POS]: 对话分隔提示的时间线投影，不创建助手消息或改变父轮次。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionTask } from '@monkeyai/protocol'
import type { SessionView } from './types'

export function taskStopNotices(view: Pick<SessionView, 'tasks' | 'messages' | 'olderCursor' | 'newerCursor'>) {
  const notices = new Map<number, { task: SessionTask; at: number }[]>()
  const first = view.messages[0]
  const last = view.messages.at(-1)
  const start = (message: SessionView['messages'][number]) => message.startedAt ?? message.at
  const stops = view.tasks.flatMap(task => (task.userStops ?? []).map(at => ({ task, at }))).sort((a, b) => a.at - b.at)
  for (const stop of stops) {
    if (view.olderCursor !== null && (!first || stop.at < start(first))) continue
    if (view.newerCursor !== null && (!last || stop.at > (last.endedAt ?? last.at))) continue
    let index = view.messages.length - 1
    while (index >= 0 && start(view.messages[index]) > stop.at) index--
    const group = notices.get(index) ?? []
    group.push(stop)
    notices.set(index, group)
  }
  return notices
}
