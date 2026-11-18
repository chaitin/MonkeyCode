/**
 * [INPUT]: 依赖当前账号、云电脑控制面客户端与轮询间隔。
 * [OUTPUT]: 提供服务端实例分页、跨页身份索引与变更提交；规格冲突后重读目录。
 * [POS]: 设备设置的云电脑状态；账号切换隔离迟到结果，读取失败保留最后快照并禁用操作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ENVIRONMENT_POLL_MS, ENVIRONMENT_MAX_BACKOFF_MS, type CloudEnvironment, type EnvironmentIssue, type EnvironmentSpecification } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'
import { environmentClient, type NewEnvironmentChange } from '@/services/environments'

export function useCloudComputers(enabled: boolean, refreshKey: number) {
  const account = useAuth(state => state.account)
  const client = useMemo(() => account ? environmentClient({ serverUrl: account.server.url, userId: account.user.id }) : null, [account?.server.url, account?.user.id])
  const [items, setItems] = useState<CloudEnvironment[]>([])
  const [machineIds, setMachineIds] = useState<Set<string>>(() => new Set())
  const [machinesLoading, setMachinesLoading] = useState(enabled)
  const [machinesIssue, setMachinesIssue] = useState<EnvironmentIssue | null>(null)
  const [page, setPage] = useState(1)
  const [supported, setSupported] = useState(false)
  const [specifications, setSpecifications] = useState<EnvironmentSpecification[]>([])
  const [catalogError, setCatalogError] = useState('')
  const [catalogRevision, reloadCatalog] = useState(0)
  const [issue, setIssue] = useState<EnvironmentIssue | null>(null)
  const [actionIssue, setActionIssue] = useState<EnvironmentIssue | null>(null)
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const alive = useRef(false)
  const sending = useRef(false)
  const readVersion = useRef(0)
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

  useEffect(() => {
    setSpecifications([])
    setCatalogError('')
    if (!enabled || !supported || !client) return
    let active = true
    void client.specifications().then(result => {
      if (!active) return
      if (result.error) setCatalogError(['not_found', 'unsupported'].includes(result.error.code) ? 'catalog_unsupported' : result.error.code)
      else {
        setSpecifications(result.data.items)
        if (!result.data.items.length) setCatalogError('empty_catalog')
      }
    }).catch(() => { if (active) setCatalogError('unavailable') })
    return () => { active = false }
  }, [client, enabled, supported, refreshKey, catalogRevision])

  const canChange = supported && !issue && !busy
  const canCreate = canChange && specifications.length > 0
  const change = async (input: NewEnvironmentChange): Promise<boolean> => {
    if (!client || sending.current || !(input.action === 'create' ? canCreate : canChange)) return false
    readVersion.current++
    sending.current = true; setBusy(true); setActionIssue(null)
    try {
      const record = await client.prepare(input)
      if (!alive.current) return false
      let result = await client.send(record)
      // --- 当前申请的回执丢失时，只用原键原参数再发一次。 ---
      if (alive.current && input.action === 'create' && result.error?.uncertain &&
          ['unavailable', 'invalid_environment_response'].includes(result.error.code)) {
        result = await client.send(record)
      }
      if (!alive.current) return false
      setActionIssue(result.error ?? null)
      if (result.error && ['specification_changed', 'specification_unavailable'].includes(result.error.code)) {
        setSpecifications([])
        reloadCatalog(value => value + 1)
      }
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
  return { specifications, catalogError, canCreate, client, items, machineIds, machinesLoading, machinesIssue, page, setPage, supported, issue, actionIssue, clearActionIssue: () => setActionIssue(null), busy, change, refresh, canChange }
}
export type CloudComputersState = ReturnType<typeof useCloudComputers>
