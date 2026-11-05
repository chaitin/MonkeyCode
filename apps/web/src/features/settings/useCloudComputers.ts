/**
 * [INPUT]: 依赖当前账号、云电脑控制面客户端与轮询间隔。
 * [OUTPUT]: 提供分页状态、跨页设备身份索引、退避刷新、待确认请求恢复和显式变更动作。
 * [POS]: 设备设置的云电脑状态；账号切换隔离迟到结果，读取失败保留最后快照并禁用操作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ENVIRONMENT_POLL_MS, ENVIRONMENT_MAX_BACKOFF_MS, type CloudEnvironment, type EnvironmentIssue } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'
import { environmentClient, type NewEnvironmentChange, type PendingEnvironmentChange } from '@/services/environments'

export function useCloudComputers(enabled: boolean, refreshKey: number) {
  const account = useAuth(state => state.account)
  const client = useMemo(() => account ? environmentClient({ serverUrl: account.server.url, userId: account.user.id }) : null, [account?.server.url, account?.user.id])
  const [items, setItems] = useState<CloudEnvironment[]>([])
  const [machineIds, setMachineIds] = useState<Set<string>>(() => new Set())
  const [machinesLoading, setMachinesLoading] = useState(enabled)
  const [machinesIssue, setMachinesIssue] = useState<EnvironmentIssue | null>(null)
  const [page, setPage] = useState(1)
  const [supported, setSupported] = useState(false)
  const [issue, setIssue] = useState<EnvironmentIssue | null>(null)
  const [actionIssue, setActionIssue] = useState<EnvironmentIssue | null>(null)
  const [pending, setPending] = useState<PendingEnvironmentChange[]>([])
  const [storageReady, setStorageReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const alive = useRef(false)
  const sending = useRef(false)
  const readVersion = useRef(0)
  const recordVersion = useRef(0)
  const refresh = useCallback(() => { readVersion.current++; setRevision(value => value + 1) }, [])

  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    if (!enabled || !client) { setMachinesLoading(false); return }
    const controller = new AbortController()
    setMachinesLoading(true); setMachinesIssue(null)
    void client.machineIds(controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (result.data) setMachineIds(value => new Set([...value, ...result.data]))
      setMachinesIssue(result.error?.code === 'unsupported' ? null : result.error ?? null)
    }).catch(() => {
      if (!controller.signal.aborted) setMachinesIssue({ code: 'unavailable', uncertain: false })
    }).finally(() => { if (!controller.signal.aborted) setMachinesLoading(false) })
    return () => { controller.abort() }
  }, [client, enabled, refreshKey])
  useEffect(() => {
    if (!enabled || !client) return
    if (sending.current) return
    let canceled = false
    const version = recordVersion.current
    void client.pending().then(records => {
      if (!canceled && version === recordVersion.current) { setPending(records); setStorageReady(true) }
    }).catch(() => {
      if (!canceled && version === recordVersion.current) { setStorageReady(false); setActionIssue({ code: 'environment_storage_unavailable', uncertain: false }) }
    })
    return () => { canceled = true }
  }, [client, enabled, refreshKey])

  useEffect(() => {
    if (!enabled || !client) return
    let canceled = false, delay = ENVIRONMENT_POLL_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      const version = readVersion.current
      let failure: EnvironmentIssue | null = null
      try {
        const result = await client.list(page)
        if (canceled || version !== readVersion.current) return
        failure = result.error ?? null
        if (result.data) {
          setItems(result.data.items); setSupported(true)
          setMachineIds(value => new Set([...value, ...result.data.items.flatMap(item => item.machine_id ? [item.machine_id] : [])]))
        }
        if (result.error?.code === 'unsupported') setSupported(false)
      } catch { failure = { code: 'unavailable', uncertain: false } }
      if (canceled || version !== readVersion.current) return
      setIssue(failure)
      if (failure && ['unsupported', 'permission_denied', 'auth_required'].includes(failure.code)) return
      delay = failure ? Math.min(delay * 2, ENVIRONMENT_MAX_BACKOFF_MS) : ENVIRONMENT_POLL_MS
      timer = setTimeout(() => { void poll() }, delay)
    }
    void poll()
    return () => { canceled = true; clearTimeout(timer) }
  }, [client, enabled, page, revision, refreshKey])

  const change = async (input: NewEnvironmentChange | PendingEnvironmentChange): Promise<boolean> => {
    if (!client || sending.current || !storageReady) return false
    if (!('key' in input) && (pending.length || issue || !supported)) return false
    readVersion.current++; recordVersion.current++
    sending.current = true; setBusy(true); setActionIssue(null)
    try {
      const record = 'key' in input ? input : await client.prepare(input)
      if (!alive.current) return false
      setPending(value => value.some(item => item.key === record.key) ? value : [...value, record])
      const result = await client.send(record)
      if (!alive.current) return false
      if (!result.error?.uncertain) setPending(value => value.filter(item => item.key !== record.key))
      setActionIssue(result.error ?? null)
      if (result.data) {
        setItems(value => [result.data.environment, ...value.filter(item => item.id !== result.data.environment.id)])
        if (result.data.environment.machine_id) setMachineIds(value => new Set([...value, result.data.environment.machine_id!]))
        setPage(1)
      }
      return !result.error
    } catch {
      if (alive.current) setActionIssue({ code: 'environment_storage_unavailable', uncertain: true })
      return false
    } finally {
      sending.current = false
      if (alive.current) { setBusy(false); refresh() }
    }
  }
  return { client, items, machineIds, machinesLoading, machinesIssue, page, setPage, supported, issue, actionIssue, pending, busy, change, refresh, canChange: supported && !issue && storageReady && !busy && !pending.length }
}
export type CloudComputersState = ReturnType<typeof useCloudComputers>
