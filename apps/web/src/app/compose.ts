import { setSessionsHooks } from '@/features/sessions/hooks'
import { useSessions } from '@/features/sessions/store'
import { useSettings } from '@/features/settings/store'
import { useBilling } from '@/features/billing/store'
import { useAuth } from '@/entities/account/store'

// 组合根：feature 之间不直接 import，跨 feature 的联动在这里接线。启动时调用一次。
export function composeStores(): void {
  // 同步清除积分，避免 React 的账号切换 effect 执行前闪出上一个账号的数据。
  useAuth.subscribe((next, previous) => {
    if (next.account?.id !== previous.account?.id || next.account?.server.url !== previous.account?.server.url) useBilling.getState().reset()
  })
  // 关掉工具小结开关时，运行时立刻停发，但已经画出来的进度条要等轮次结束才会消失。这里当场收掉。
  useSettings.subscribe((next, previous) => {
    if (previous.config?.display.tool_summaries !== false && next.config?.display.tool_summaries === false) useSessions.getState().clearToolProgress()
  })
  setSessionsHooks({
    onReset: () => { useSettings.getState().reset(); useBilling.getState().reset() },
    onActivitySettled: () => useBilling.getState().invalidate(),
    // 已经拉过配置的话就刷新一遍；没拉过的等页面自己拉
    onConfigChanged: () => {
      if (useSettings.getState().config) void useSettings.getState().load()
    },
    onResourcesChanged: (value) => useSettings.getState().receiveResources(value),
    onSkillPackagesChanged: value => useSettings.getState().receiveSkillPackages(value.items),
  })
}
