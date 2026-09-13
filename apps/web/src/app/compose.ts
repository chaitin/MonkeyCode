import { setSessionsHooks } from '@/features/sessions/hooks'
import { useSettings } from '@/features/settings/store'

// 组合根：feature 之间不直接 import，跨 feature 的联动在这里接线。启动时调用一次。
export function composeStores(): void {
  setSessionsHooks({
    onReset: () => useSettings.getState().reset(),
    // 已经拉过配置的话就刷新一遍；没拉过的等页面自己拉
    onConfigChanged: () => {
      if (useSettings.getState().config) void useSettings.getState().load()
    },
    onResourcesChanged: (value) => useSettings.getState().receiveResources(value),
  })
}
