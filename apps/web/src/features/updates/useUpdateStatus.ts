/**
 * [INPUT]: 依赖宿主更新接口、watchUpdateStatus 和 React 生命周期。
 * [OUTPUT]: 导出 useUpdateStatus，返回当前状态与手动检查动作。
 * [POS]: 更新界面的订阅适配层；挂载时订阅，卸载时清理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { UpdateStatus } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { watchUpdateStatus } from './status'

export function useUpdateStatus() {
  const [status, setStatus] = useState<UpdateStatus>({ state: 'idle' })
  const watcher = useRef<ReturnType<typeof watchUpdateStatus> | null>(null)
  useEffect(() => {
    const current = watchUpdateStatus(host, setStatus)
    watcher.current = current
    return () => { current.dispose(); watcher.current = null }
  }, [])
  const check = useCallback(() => watcher.current?.refresh() ?? Promise.resolve(), [])
  return { status, check }
}
