import type { BillingState } from './store'

/** 纯调度决策，只在积分页打开期间使用：隐藏窗口、已失效身份和不支持的服务端均不自动轮询。 */
export function nextBillingRefresh(state: BillingState, now: number): number | null {
  if (state.overviewLoading || ['unsupported', 'unauthorized', 'forbidden'].includes(state.overviewIssue ?? '')) return null
  if (!state.lastAttempt) return now
  let due = state.lastAttempt + 15_000
  if (state.activityRevision > state.overviewRevision) due = Math.min(due, Math.max(state.activityAt + 1_000, state.lastAttempt + 3_000))
  if (!state.overviewIssue && state.overview) {
    const end = Date.parse(state.overview.account.period_end_at)
    if (end > state.lastAttempt) due = Math.min(due, end + 50)
  }
  return Math.max(now, due)
}
