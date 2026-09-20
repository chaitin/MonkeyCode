import { useEffect } from 'react'
import { useBilling } from './store'
import { nextBillingRefresh } from './refresh'

/** 由 AppShell 提供会话活动状态，billing 不依赖 sessions/settings feature。 */
export function BillingSync({ ready, active }: { ready: boolean; active: boolean }) {
  useEffect(() => {
    if (!ready) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      clearTimeout(timer)
      if (document.visibilityState === 'hidden') return
      const state = useBilling.getState()
      const next = nextBillingRefresh(state, active, Date.now())
      if (next === null) return
      timer = setTimeout(() => { void useBilling.getState().refreshOverview(true) }, Math.min(2_147_483_647, Math.max(0, next - Date.now())))
    }
    const unsubscribe = useBilling.subscribe(schedule)
    document.addEventListener('visibilitychange', schedule)
    window.addEventListener('focus', schedule)
    schedule()
    return () => {
      clearTimeout(timer)
      unsubscribe()
      document.removeEventListener('visibilitychange', schedule)
      window.removeEventListener('focus', schedule)
    }
  }, [ready, active])
  return null
}
