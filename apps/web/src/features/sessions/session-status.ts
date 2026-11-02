/**
 * [INPUT]: 依赖会话状态、待响应交互与提醒类型。
 * [OUTPUT]: 提供与画布归属独立的设计执行身份判断、侧栏标记优先级、项目状态汇总与页头状态展示。
 * [POS]: 会话状态的展示规则；组件负责渲染，调用方提供执行状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionNotice, SessionStatus, SessionSummary } from './store'

/** 已确认的执行专家优先；旧记录缺少身份和有效配置版本时才沿用设计标记。 */
export function isDesignExecutor(session: Pick<SessionSummary, 'expertId' | 'configurationRevision' | 'design'>): boolean {
  return session.expertId === 'monkeyai-design' || (session.expertId === undefined && (session.configurationRevision ?? 0) === 0 && Boolean(session.design))
}

export type DisplayStatus = 'running' | 'success' | 'error' | 'interrupted' | 'awaitingApproval' | 'awaitingInput'

export function hasPendingStyleChoice(toolCalls?: Record<string, { name?: string; status?: string }>, selectedEmptyHtml = false): boolean {
  return Object.values(toolCalls ?? {}).some(tool => ['pending', 'in_progress'].includes(tool.status ?? '')
    && ((tool.name ?? '').endsWith('design_await_style_choice') || (tool.name ?? '').endsWith('canvas_create_html')
      || (selectedEmptyHtml && (tool.name ?? '').endsWith('canvas_get_selection'))))
}

/**
 * 侧栏圆点只表示需要看一眼的事：待处理的请求、正在执行、还没看过的结果（出错、中断、完成）。
 * 持久化的出错和中断状态本身不产生圆点，进入会话就算看过；页头文字仍由 sessionDisplayStatus 给出。
 * 主轮次结束但后台子代理还在跑，也算正在执行（后台命令不算，理由同 hasRunningAgents），只是让位于已经定性的出错和中断。
 */
export function sessionBadgeStatus(status: SessionStatus, ask: boolean, question: boolean, attention?: SessionNotice, agentsRunning = false): DisplayStatus | null {
  if (ask) return 'awaitingApproval'
  if (question) return 'awaitingInput'
  if (status === 'running') return 'running'
  if (attention?.kind === 'error') return 'error'
  if (attention?.kind === 'interrupted') return 'interrupted'
  if (agentsRunning) return 'running'
  if (attention?.kind === 'success') return 'success'
  return null
}

/** 圆点的紧急程度，从高到低：要你回应的请求、正在执行、还没看过的结果；与 sessionBadgeStatus 的判定顺序一致 */
export const badgeOrder: DisplayStatus[] = ['awaitingApproval', 'awaitingInput', 'running', 'error', 'interrupted', 'success']

/**
 * 项目折叠时，它下面所有任务的圆点合成一个：显示最紧急的那种，其余只进悬停说明。
 * 一个圆点都没有就返回 null，项目行和平时一样干净。
 */
export function rollupBadgeStatus(statuses: Iterable<DisplayStatus | null>): { status: DisplayStatus; counts: Partial<Record<DisplayStatus, number>> } | null {
  const counts: Partial<Record<DisplayStatus, number>> = {}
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
