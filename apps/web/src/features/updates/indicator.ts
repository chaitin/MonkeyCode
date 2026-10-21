import type { UpdateStatus } from '@monkeyai/host-bridge'

/** 侧栏更新入口与设置导航红点共用：没有返回值就是这会儿没什么可更新的 */
export interface UpdateIndicator {
  state: 'available' | 'downloading' | 'downloaded' | 'error'
  version: string
  /** 点过“稍后提醒我”：入口留着，但退一档，不再抢注意力 */
  postponed: boolean
}

// “跳过此版本”是明说了别再提这一版，入口跟着消失，下一版再回来；“稍后提醒我”只是这一次别打扰，
// 24 小时后弹窗自己会回来，在那之前侧栏留一个淡入口、设置导航保留红点，想起来了随时找得回去。
export function updateIndicator(status: UpdateStatus, now = Date.now()): UpdateIndicator | null {
  const { state, version } = status
  if (!version || status.skipped) return null
  // available 只说明服务器上有这一版，下载开始后它仍留在状态里；能不能下由 canDownload 说了算。
  // 下载中断和检查失败都落在 error：那一版仍然等着装，关掉报错弹窗之后，正是最需要一个入口回去重试的时候。
  if (state === 'available' || state === 'error') {
    if (!status.canDownload) return null
  } else if (state !== 'downloading' && state !== 'downloaded') return null
  return { state, version, postponed: (status.remindAt ?? 0) > now }
}
