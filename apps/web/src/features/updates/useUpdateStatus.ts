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
