/**
 * [INPUT]: 依赖状态投影、会话摘要、历史缓冲和完成提醒。
 * [OUTPUT]: 应用状态通知，将其他窗口创建的任务补入列表，保留子会话归属及后台任务的完成语义。 活动目标不逐轮报完成，仅按真实终态提醒。
 * [POS]: 会话状态事件的编排层；大字段的读取由 state-reader 协调。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionStateNotification } from '@monkeyai/protocol'
import type { SessionSummary, SessionView } from './types'
import { applyState, summaryFromState } from './transcript'
import { hasRunningAgents, type createAttention } from './attention'
import { sessionsHooks } from './hooks'

interface Options {
  view(id: string): SessionView | undefined
  summary(id: string): SessionSummary | undefined
  add(summary: SessionSummary): void
  patchView(id: string, update: (view: SessionView) => SessionView): void
  patchSummary(id: string, value: Partial<SessionSummary>): void
  buffer(value: SessionStateNotification): void
  queue(id: string, seq: number): void
  refresh(id: string): void
  attention: ReturnType<typeof createAttention>
}

export function createStateEvents(options: Options) {
  return (notification: SessionStateNotification, replay = false): void => {
    const { sessionId, state, finish, eventSeq } = notification
    if (notification.queueChanged && options.view(sessionId) && eventSeq > (options.view(sessionId)!.queueSeq ?? -1)) options.queue(sessionId, eventSeq)
    if (!replay && (finish || (state.status && state.status !== 'running') || state.tasks?.some(task => task.status !== 'running') || notification.taskSummary?.settled)) sessionsHooks.onActivitySettled()
    options.buffer(notification)
    const summary = summaryFromState(notification)
    if (typeof state.cwd === 'string' && !options.summary(sessionId)) {
      options.add({ id: sessionId, cwd: state.cwd, projectId: state.projectId, isDefaultWorkspace: state.isDefaultWorkspace, title: '', status: state.parent ? 'running' : 'created', updatedAt: '', ...summary })
    }
    options.patchView(sessionId, view => applyState(view, notification))
    if (summary) options.patchSummary(sessionId, summary)
    const child = Boolean(state.parent || options.view(sessionId)?.parent || options.summary(sessionId)?.parent)
    const patched = options.view(sessionId)
    const current = options.summary(sessionId)
    const goal = patched?.goal
    const goalActive = Boolean(goal?.is_current && goal.status === 'active')
    if (!replay && state.goal && (!goal?.is_current || !['active', 'complete'].includes(goal.status))) options.attention.running.delete(sessionId)
    const agentsRunning = summary?.agentsRunning ?? current?.agentsRunning ?? hasRunningAgents(patched)
    if (child) { /* 子会话由父会话统一提醒。 */ }
    else if (state.status && !replay) options.attention.trackStatus(sessionId, state.status, goalActive ? false : notification.queueContinues, agentsRunning || goalActive)
    else if ((state.goal !== undefined || state.tasks || notification.taskSummary) && !replay && (patched?.status || current?.status)) options.attention.trackStatus(sessionId, patched?.status ?? current!.status, false, agentsRunning || goalActive)
    else if (!replay && notification.queue?.submittingId && !notification.queue.dispatchingId && notification.queue.messages.some(message => message.id === notification.queue!.submittingId)) options.attention.trackStatus(sessionId, 'running')
    const view = options.view(sessionId)
    if (finish && view && !replay) {
      if (view.newerCursor !== null) options.patchView(sessionId, value => ({ ...value, newMessages: true }))
      else options.refresh(sessionId)
    }
  }
}
