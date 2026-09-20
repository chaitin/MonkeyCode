import { creditUnits } from '@monkeyai/protocol'
import type { BillingState } from './store'

/** 纯调度决策：隐藏窗口、已失效身份和不支持的服务端均不自动轮询。 */
export function nextBillingRefresh(state: BillingState, active: boolean, now: number): number | null {
  if (state.overviewLoading || ['unsupported', 'unauthorized', 'forbidden'].includes(state.overviewIssue ?? '')) return null
  if (!state.lastAttempt) return now
  let due = state.lastAttempt + (active ? 15_000 : 60_000)
  if (state.activityRevision > state.overviewRevision) due = Math.min(due, Math.max(state.activityAt + 1_000, state.lastAttempt + 3_000))
  if (!state.overviewIssue && state.overview) {
    const end = Date.parse(state.overview.account.period_end_at)
    if (end > state.lastAttempt) due = Math.min(due, end + 50)
    if (state.activityAt && creditUnits(state.overview.account.frozen) > 0n) {
      const followup = [2_000, 5_000, 10_000].map(delay => state.activityAt + delay).find(at => at > state.lastAttempt)
      if (followup !== undefined) due = Math.min(due, Math.max(followup, state.lastAttempt + 3_000))
    }
  }
  return Math.max(now, due)
}
