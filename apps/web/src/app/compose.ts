/**
 * [INPUT]: 依赖会话 hooks、配置状态、账号状态、计费状态与工作台激活事件。
 * [OUTPUT]: 提供 composeStores，接线跨 feature 的状态通知与清理动作。
 * [POS]: app 的状态组合根；feature 间的联动由此注入，启动时调用一次。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { setSessionsHooks } from '@/features/sessions/hooks'
import { useSessions } from '@/features/sessions/store'
import { useSettings } from '@/features/settings/store'
import { announceRemovedSkills } from '@/features/settings/removed-skills'
import { useBilling } from '@/features/billing/store'
import { useAuth } from '@/entities/account/store'
import { host, windowTarget } from '@/services/host'

// 组合根：feature 之间不直接 import，跨 feature 的联动在这里接线。启动时调用一次。
export function composeStores(): void {
  host.devices?.onActivated?.(() => {
    // 应用资源页可能已修改目录；回到远程工作台时只刷新该设备的执行视图。
    if (windowTarget()?.transport === 'relay' && useSessions.getState().ready) void useSettings.getState().syncNow().catch(() => {})
  })
  // 同步清除积分，避免 React 的账号切换 effect 执行前闪出上一个账号的数据。
  useAuth.subscribe((next, previous) => {
    if (next.account?.id !== previous.account?.id || next.account?.server.url !== previous.account?.server.url) useBilling.getState().reset()
  })
  // 关掉工具小结开关时，运行时立刻停发，但已经画出来的进度条要等轮次结束才会消失。这里当场收掉。
  useSettings.subscribe((next, previous) => {
    if (previous.config?.display.tool_summaries !== false && next.config?.display.tool_summaries === false) useSessions.getState().clearToolProgress()
  })
  // 运行时自动移除已确认删除的技能后，无论状态来自通知还是主动读取，都提示一次
  useSettings.subscribe((next, previous) => {
    if (next.sessionResources === previous.sessionResources) return
    for (const [id, state] of Object.entries(next.sessionResources)) if (state !== previous.sessionResources[id]) announceRemovedSkills(state)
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
