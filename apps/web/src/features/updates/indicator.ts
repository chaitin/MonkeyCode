/**
 * [INPUT]: 依赖宿主 UpdateStatus 的版本、可下载标记和跳过偏好。
 * [OUTPUT]: 导出 updateIndicator 与 UpdateIndicator，判断是否提示可查看的更新。
 * [POS]: 更新操作和红点的共享规则，不触发检查、下载或提醒弹窗。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { UpdateStatus } from '@monkeyai/host-bridge'

/** 更新操作与各处红点共用：没有返回值就保留手动检查，不显示版本提醒。 */
export interface UpdateIndicator {
  state: 'available' | 'downloading' | 'downloaded' | 'error'
  version: string
}

// 跳过版本隐藏红点但保留手动检查；稍后提醒只延后弹窗，菜单与设置仍可查看该版本。
export function updateIndicator(status: UpdateStatus): UpdateIndicator | null {
  const { state, version } = status
  if (!version || status.skipped) return null
  // available 只说明服务器上有这一版，下载开始后它仍留在状态里；能不能下由 canDownload 说了算。
  // 下载中断和检查失败都落在 error：那一版仍然等着装，关掉报错弹窗之后，正是最需要一个入口回去重试的时候。
  if (state === 'available' || state === 'error') {
    if (!status.canDownload) return null
  } else if (state !== 'downloading' && state !== 'downloaded') return null
  return { state, version }
}
