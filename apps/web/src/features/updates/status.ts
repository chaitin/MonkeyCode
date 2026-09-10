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
