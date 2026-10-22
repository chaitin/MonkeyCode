/**
 * [INPUT]: 依赖注入的宿主更新查询、检查及可选状态订阅接口。
 * [OUTPUT]: 导出 watchUpdateStatus，提供刷新与清理方法，查询失败发布错误状态。
 * [POS]: 更新状态的顺序保护；修订号或推送先后关系阻止迟到响应覆盖新状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { HostApi, UpdateStatus } from '@monkeyai/host-bridge'

type UpdateHost = Pick<HostApi, 'getUpdateStatus' | 'checkForUpdates'> & Partial<Pick<HostApi, 'onUpdateStatus'>>

export function watchUpdateStatus(api: UpdateHost, listener: (status: UpdateStatus) => void) {
  let active = true
  let revision = -1
  let events = 0
  const publish = (status: UpdateStatus) => {
    if (!active || (status.revision !== undefined && status.revision < revision)) return
    if (status.revision !== undefined) revision = status.revision
    listener(status)
  }
  const read = async (operation: () => Promise<UpdateStatus>) => {
    const before = events
    try {
      const next = await operation()
      if (before === events || next.revision !== undefined) publish(next)
    } catch (error) {
      if (before === events) publish({ state: 'error', message: (error as Error).message })
    }
  }
  const unsubscribe = typeof api.onUpdateStatus === 'function'
    ? api.onUpdateStatus(next => { events++; publish(next) })
    : undefined
  // 开发时 renderer 可能先于 preload 热更新；旧宿主仍可用轮询接收状态。
  const timer = unsubscribe ? undefined : setInterval(() => void read(() => api.getUpdateStatus()), 1000)
  void read(() => api.getUpdateStatus())
  return {
    refresh: () => read(() => api.checkForUpdates()),
    dispose() { active = false; unsubscribe?.(); if (timer) clearInterval(timer) },
  }
}
