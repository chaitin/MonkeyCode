/**
 * [INPUT]: 依赖窗口目标、账号、目录能力和宿主原生选择器。
 * [OUTPUT]: 提供目录选择 Promise、可用状态及远程弹窗。
 * [POS]: 目录选择的设备分派；账号变化或卸载时取消未完成选择。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ErrorCode } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'
import { clientDirectories } from '@/services/acp/directories'
import { host, windowTarget } from '@/services/host'
import { DirectoryPickerDialog } from './DirectoryPickerDialog'

export function useFolderPicker() {
  const accountId = useAuth(state => state.account?.id)
  const scope = useRef(accountId)
  scope.current = accountId
  const mounted = useRef(true)
  const supported = useSyncExternalStore(clientDirectories.subscribe, clientDirectories.getSnapshot)
  const [request, setRequest] = useState<{ initialPath?: string; name: string } | null>(null)
  const pending = useRef<{ accountId: string | undefined; promise: Promise<string | null>; resolve(path: string | null): void } | null>(null)
  const finish = useCallback((path: string | null) => {
    const active = pending.current
    pending.current = null
    if (mounted.current) setRequest(null)
    active?.resolve(active.accountId === scope.current ? path : null)
  }, [])
  useEffect(() => {
    mounted.current = true
    setRequest(null)
    return () => { mounted.current = false; finish(null) }
  }, [accountId, finish])
  const pick = useCallback(async (initialPath?: string): Promise<string | null> => {
    const target = windowTarget(), owner = scope.current
    if (target?.transport !== 'relay') {
      const path = await host.pickFolder()
      return mounted.current && scope.current === owner ? path : null
    }
    if (!clientDirectories.getSnapshot()) throw new Error(ErrorCode.directoriesUnavailable)
    if (pending.current) return pending.current.promise
    let resolve!: (path: string | null) => void
    const promise = new Promise<string | null>(done => { resolve = done })
    pending.current = { accountId: owner, promise, resolve }
    setRequest({ initialPath, name: target.name })
    return promise
  }, [])
  return {
    pick,
    available: windowTarget()?.transport === 'relay' ? supported : host.kind === 'electron',
    dialog: request ? <DirectoryPickerDialog initialPath={request.initialPath} deviceName={request.name} onSelect={finish} /> : null,
  }
}
