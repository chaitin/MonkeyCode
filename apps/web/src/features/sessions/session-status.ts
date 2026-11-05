/**
 * [INPUT]: 依赖会话状态、待响应交互与提醒类型。
 * [OUTPUT]: 提供设计执行身份判断、侧栏执行状态、四类提醒及项目汇总；页头保留完整执行状态。
 * [POS]: 会话状态的展示规则；组件负责渲染，调用方提供执行状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SessionNotice, SessionStatus, SessionSummary } from './store'

/** 已确认的执行专家优先；旧记录缺少身份和有效配置版本时才沿用设计标记。 */
export function isDesignExecutor(session: Pick<SessionSummary, 'expertId' | 'configurationRevision' | 'design'>): boolean {
  return session.expertId === 'monkeyai-design' || (session.expertId === undefined && (session.configurationRevision ?? 0) === 0 && Boolean(session.design))
}

export type DisplayStatus = 'running' | 'success' | 'error' | 'interrupted' | 'awaitingApproval' | 'awaitingInput'
export type SidebarStatus = Exclude<DisplayStatus, 'interrupted'>

export function hasPendingStyleChoice(toolCalls?: Record<string, { name?: string; status?: string }>, selectedEmptyHtml = false): boolean {
  return Object.values(toolCalls ?? {}).some(tool => ['pending', 'in_progress'].includes(tool.status ?? '')
    && ((tool.name ?? '').endsWith('design_await_style_choice') || (tool.name ?? '').endsWith('canvas_create_html')
      || (selectedEmptyHtml && (tool.name ?? '').endsWith('canvas_get_selection'))))
}

/**
 * 侧栏显示执行中、待处理请求及未读出错和完成；中断及已读结果不显示。
 * 新一轮执行压住旧结果；后台子代理未结束时不报完成，已定性的出错仍可提醒。
 * 请求由交互回执或撤销消除，结果由 attention 的已读规则消除。
 */
export function sessionBadgeStatus(status: SessionStatus, ask: boolean, question: boolean, attention?: SessionNotice, agentsRunning = false): SidebarStatus | null {
  if (ask) return 'awaitingApproval'
  if (question) return 'awaitingInput'
  if (status === 'running') return 'running'
  if (attention?.kind === 'error') return 'error'
  if (agentsRunning) return 'running'
  if (attention?.kind === 'success') return 'success'
  return null
}

/** 同一位置只展示最高优先级：待确认、待回复、未读出错、执行中、未读完成。 */
export const badgeOrder: SidebarStatus[] = ['awaitingApproval', 'awaitingInput', 'error', 'running', 'success']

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
