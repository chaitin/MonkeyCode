/**
 * [INPUT]: 依赖积分 store、刷新时机计算及窗口可见性和焦点事件。
 * [OUTPUT]: 提供 BillingSync，在积分页挂载期间刷新概览。
 * [POS]: 积分设置页的同步生命周期；隐藏时停计时，卸载时取消订阅和定时器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect } from 'react'
import { useBilling } from './store'
import { nextBillingRefresh } from './refresh'

/** 积分页打开期间挂载：定时刷新概览，页面关闭即停，不在后台轮询。积分只在这一页展示。 */
export function BillingSync({ ready }: { ready: boolean }) {
  useEffect(() => {
    if (!ready) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      clearTimeout(timer)
      if (document.visibilityState === 'hidden') return
      const state = useBilling.getState()
      const next = nextBillingRefresh(state, Date.now())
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
  }, [ready])
  return null
}
