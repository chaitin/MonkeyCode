import type { SessionNotice, SessionStatus } from './store'

export type DisplayStatus = 'running' | 'success' | 'error' | 'interrupted' | 'awaitingApproval' | 'awaitingInput'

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
