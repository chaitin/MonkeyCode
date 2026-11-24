/**
 * [INPUT]: 依赖任务中已确认的用户停止记录及当前历史区间。
 * [OUTPUT]: 按当前页的消息时间分组提示，供已确认的任务停止和模型切换共用。
 * [POS]: 对话分隔提示的时间线投影，不创建助手消息或改变父轮次。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionView } from './types'

export function taskStopNotices(view: Pick<SessionView, 'tasks' | 'messages' | 'olderCursor' | 'newerCursor'>) {
  const stops = view.tasks.flatMap(task => (task.userStops ?? []).map(at => ({ task, at }))).sort((a, b) => a.at - b.at)
  return noticesByMessage(view, stops)
}

export function noticesByMessage<T extends { at: number }>(view: Pick<SessionView, 'messages' | 'olderCursor' | 'newerCursor'>, items: readonly T[]) {
  const notices = new Map<number, T[]>()
  const first = view.messages[0]
  const last = view.messages.at(-1)
  const start = (message: SessionView['messages'][number]) => message.startedAt ?? message.at
  for (const item of items) {
    if (view.olderCursor !== null && (!first || item.at < start(first))) continue
    if (view.newerCursor !== null && (!last || item.at > (last.endedAt ?? last.at))) continue
    let index = view.messages.length - 1
    while (index >= 0 && start(view.messages[index]) > item.at) index--
    const group = notices.get(index) ?? []
    group.push(item)
    notices.set(index, group)
  }
  return notices
}
