/**
 * [INPUT]: 依赖状态投影、会话摘要、历史缓冲和完成提醒。
 * [OUTPUT]: 应用状态通知，将其他窗口创建的任务补入列表；准备与执行分别跟踪，旧队列快照及已发出输入不重开准备。执行与任务修订分别拒绝旧通知；后台任务和目标摘要共同决定完成时机。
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
  // 正文快照可回放；实时执行状态和任务摘要各自按修订前进，视图回收不清掉修订。
  const revisions = new Map<string, { execution: number; tasks: number }>()
  const onState = (notification: SessionStateNotification, replay = false): void => {
    if (!replay) {
      const { sessionId, eventSeq } = notification
      const previous = revisions.get(sessionId) ?? { execution: -1, tasks: -1 }
      const execution = notification.state.status !== undefined || Object.hasOwn(notification.state, 'executionId') || notification.finish
      const tasks = notification.state.tasks !== undefined || notification.taskSummary !== undefined
      const staleExecution = execution && eventSeq < previous.execution
      const staleTasks = tasks && eventSeq < previous.tasks
      if (staleExecution || staleTasks) {
        notification = { ...notification, state: { ...notification.state } }
        if (staleExecution) {
          delete notification.state.status
          delete notification.state.executionId
          delete notification.state.lastError
          delete notification.state.lastErrorInTranscript
          notification.finish = false
        }
        if (staleTasks) { delete notification.state.tasks; delete notification.taskSummary }
      }
      if (execution || tasks) revisions.set(sessionId, { execution: execution ? Math.max(previous.execution, eventSeq) : previous.execution, tasks: tasks ? Math.max(previous.tasks, eventSeq) : previous.tasks })
    }
    const { sessionId, state, finish, eventSeq } = notification
    const previousQueueSeq = options.view(sessionId)?.queueSeq ?? -1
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
    const goal = current?.goalSummary !== undefined ? current.goalSummary : patched?.goal
    if (!child && !replay && notification.queue && eventSeq > previousQueueSeq && eventSeq >= (revisions.get(sessionId)?.execution ?? -1)) {
      const queue = patched?.queue ?? notification.queue
      options.attention.trackPreparation(sessionId, Boolean(queue.submittingId && !queue.dispatchingId && queue.messages.some(message => message.id === queue.submittingId)))
    }
    const goalChanged = state.goal !== undefined || notification.goalSummary !== undefined
    const agentsRunning = summary?.agentsRunning ?? current?.agentsRunning ?? hasRunningAgents(patched)
    if (child) { /* 子会话由父会话统一提醒。 */ }
    else if (state.status && !replay) options.attention.trackStatus(sessionId, state.status, { continuing: notification.queueContinues, agentsRunning, finished: finish, goal })
    else if ((goalChanged || state.tasks || notification.taskSummary) && !replay && options.attention.active.get(sessionId)?.phase !== 'preparing' && (patched?.status || current?.status)) options.attention.trackStatus(sessionId, patched?.status ?? current!.status, { agentsRunning, goal })
    const view = options.view(sessionId)
    if (finish && view && !replay) {
      if (view.newerCursor !== null) options.patchView(sessionId, value => ({ ...value, newMessages: true }))
      else options.refresh(sessionId)
    }
  }
  return Object.assign(onState, { clear: () => revisions.clear(), forget: (id: string) => revisions.delete(id) })
}
