import type { SessionStatus } from '@monkeyai/protocol'

// 排期和恢复回执不是会话状态。没有可信终态时不造一个标签。
export function runStatus(r: {status: string; sessionStatus?: SessionStatus; sessionStatusUnavailable?: boolean; notStarted?: boolean; detail?: string}): SessionStatus | null {
  if (r.sessionStatusUnavailable) return null
  if (r.sessionStatus) return r.sessionStatus
  if (r.notStarted) return null
  switch (r.status) {
    case 'created': return 'created'
    case 'waiting': case 'running': return 'running'
    case 'completed': case 'idle': return 'idle'
    case 'interrupted': return 'interrupted'
    case 'error': return 'error'
    case 'failed': return r.detail === 'adaptive_decision_missing' ? 'idle' : 'error'
    default: return null
  }
}

export function runStatusKey(status: SessionStatus) {
  return status === 'idle' ? 'status.success' : 'status.' + status
}

export const historyStatusOptions = ['created', 'running', 'completed', 'exception'] as const
export function historyStatusGroup(status: string | null) {
  switch (status) {
    case 'created': return 'created'
    case 'waiting': case 'running': return 'running'
    case 'idle': case 'completed': return 'completed'
    case 'interrupted': case 'runInterrupted': case 'error': case 'failed': case 'exception': return 'exception'
    default: return ''
  }
}
