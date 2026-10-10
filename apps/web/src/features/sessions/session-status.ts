import type { SessionNotice, SessionStatus } from './store'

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
