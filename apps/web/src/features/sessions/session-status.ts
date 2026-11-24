/**
 * [INPUT]: 依赖会话状态、待响应交互与提醒类型。
 * [OUTPUT]: 提供运行数量、专家身份判断、会话与折叠组的提醒优先级及后台运行类型；页头保留完整执行状态。
 * [POS]: 会话状态的展示规则；组件负责渲染，调用方提供执行状态。
 * 任务清单与运行摘要一致时提供精确数量，补读期间只提供类型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionTask } from '@monkeyai/protocol'
import type { SessionNotice, SessionStatus, SessionSummary, SessionView } from './types'

/** 已确认的执行专家优先；旧记录缺少身份和有效配置版本时才沿用设计标记。 */
export function isDesignExecutor(session: Pick<SessionSummary, 'expertId' | 'configurationRevision' | 'design'>): boolean {
  return session.expertId === 'monkeyai-design' || (session.expertId === undefined && (session.configurationRevision ?? 0) === 0 && Boolean(session.design))
}

export type DisplayStatus = 'running' | 'success' | 'error' | 'interrupted' | 'awaitingApproval' | 'awaitingInput'
export type SidebarStatus = Exclude<DisplayStatus, 'interrupted'> | 'backgroundAgents' | 'backgroundCommands' | 'backgroundMixed'

export function runningTaskCounts(tasks: readonly SessionTask[]) {
  const counts = { agent: 0, process: 0 }
  for (const task of tasks) {
    if (task.status === 'running') counts[task.type]++
  }
  return counts
}

function backgroundStatus(agentsRunning?: boolean, processesRunning?: boolean) {
  if (agentsRunning && processesRunning) return 'backgroundMixed'
  if (agentsRunning) return 'backgroundAgents'
  if (processesRunning) return 'backgroundCommands'
  return null
}

/** 摘要立即决定运行类型；清单待补读或与摘要不符时，不展示旧数量。 */
export function sessionTaskActivity(view: Pick<SessionView, 'tasks' | 'tasksDeferred'>, summary?: Pick<SessionSummary, 'agentsRunning' | 'processesRunning'>) {
  const counts = view.tasksDeferred ? null : runningTaskCounts(view.tasks)
  const agents = Boolean(counts?.agent)
  const processes = Boolean(counts?.process)
  const status = backgroundStatus(summary?.agentsRunning ?? view.tasksDeferred?.agentsRunning ?? agents, summary?.processesRunning ?? view.tasksDeferred?.processesRunning ?? processes)
  return { status, counts: status === backgroundStatus(agents, processes) ? counts : null }
}

export function hasPendingStyleChoice(toolCalls?: Record<string, { name?: string; status?: string }>, selectedEmptyHtml = false): boolean {
  return Object.values(toolCalls ?? {}).some(tool => ['pending', 'in_progress'].includes(tool.status ?? '')
    && ((tool.name ?? '').endsWith('design_await_style_choice') || (tool.name ?? '').endsWith('canvas_create_html')
      || (selectedEmptyHtml && (tool.name ?? '').endsWith('canvas_get_selection'))))
}

/**
 * 侧栏显示执行中、待处理请求及未读出错和完成；中断及已读结果不显示。
 * 新轮次执行时隐藏旧结果。子代理仍在执行时等待收尾；单独运行的后台命令让位给本轮的未读完成。
 * 请求由交互回执或撤销消除，结果由 attention 的已读规则消除。
 */
export function sessionBadgeStatus(status: SessionStatus, ask: boolean, question: boolean, attention?: SessionNotice, background: Pick<SessionSummary, 'agentsRunning' | 'processesRunning'> = {}): SidebarStatus | null {
  if (ask) return 'awaitingApproval'
  if (question) return 'awaitingInput'
  if (status === 'running') return 'running'
  if (attention?.kind === 'error') return 'error'
  if (attention?.kind === 'success' && !background.agentsRunning) return 'success'
  return backgroundStatus(background.agentsRunning, background.processesRunning)
}

/** 折叠组先展示请求、未读出错、主轮次执行或未读完成，再展示后台运行状态。 */
export const badgeOrder: SidebarStatus[] = ['awaitingApproval', 'awaitingInput', 'error', 'running', 'success', 'backgroundMixed', 'backgroundAgents', 'backgroundCommands']

/**
 * 项目折叠时汇总执行状态、待处理请求及未读结果，显示最高优先级，其余用于完整说明。
 * 没有执行状态或提醒就返回 null。
 */
export function rollupBadgeStatus(statuses: Iterable<SidebarStatus | null>): { status: SidebarStatus; counts: Partial<Record<SidebarStatus, number>> } | null {
  const counts: Partial<Record<SidebarStatus, number>> = {}
  for (const status of statuses) if (status) counts[status] = (counts[status] ?? 0) + 1
  const status = badgeOrder.find((candidate) => counts[candidate])
  return status ? { status, counts } : null
}

/** 页头与状态文字：持久化状态优先，请求其次 */
export function sessionDisplayStatus(status: SessionStatus, ask: boolean, question: boolean, attention?: SessionNotice): DisplayStatus | null {
  if (status === 'error') return 'error'
  if (ask) return 'awaitingApproval'
  if (question) return 'awaitingInput'
  if (status === 'running') return 'running'
  if (attention?.kind === 'error') return 'error'
  if (status === 'interrupted') return 'interrupted'
  if (attention?.kind === 'success') return 'success'
  return null
}
