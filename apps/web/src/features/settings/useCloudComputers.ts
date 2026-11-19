/**
 * [INPUT]: 依赖当前账号、云电脑控制面客户端与轮询间隔。
 * [OUTPUT]: 设备页首屏和跨页身份索引共用第一批实例。提供首次列表等待状态。生命周期和升级回执原位更新当前行，随后从服务端刷新。
 * [POS]: 设备设置的云电脑状态；账号切换隔离迟到结果，读取失败保留最后快照并禁用操作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ENVIRONMENT_PAGE_SIZE, ENVIRONMENT_POLL_MS, ENVIRONMENT_MAX_BACKOFF_MS, type CloudEnvironment, type EnvironmentIssue, type EnvironmentSpecification } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'
import { environmentClient, type EnvironmentClient, type NewEnvironmentChange } from '@/services/environments'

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
  const firstPage = useRef<ReturnType<EnvironmentClient['list']> | null>(null)
  const refresh = useCallback(() => { readVersion.current++; setRevision(value => value + 1) }, [])

  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    if (!enabled || !client) { setMachinesLoading(false); return }
    const controller = new AbortController()
    setMachinesLoading(true)
    firstPage.current = client.list(1, 100)
    void client.machineIds(controller.signal, firstPage.current).then(result => {
      if (controller.signal.aborted) return
      if (result.data) setMachineIds(value => new Set([...value, ...result.data]))
      setMachinesIssue(result.error?.code === 'unsupported' ? null : result.error ?? null)
    }).catch(() => {
      if (!controller.signal.aborted) setMachinesIssue({ code: 'unavailable', uncertain: false })
    }).finally(() => { if (!controller.signal.aborted) setMachinesLoading(false) })
    return () => { controller.abort(); firstPage.current = null }
  }, [client, enabled, refreshKey])
  useEffect(() => {
    if (!enabled || !client) return
    let canceled = false, delay = ENVIRONMENT_POLL_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async (initial?: ReturnType<EnvironmentClient['list']>) => {
      const version = readVersion.current
      let failure: EnvironmentIssue | null = null
      try {
        const result = await (initial ?? client.list(page))
        if (canceled || version !== readVersion.current) return
        failure = result.error ?? null
        if (result.data) {
          setItems(result.data.items.slice(0, ENVIRONMENT_PAGE_SIZE)); setSupported(true)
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
    // --- 只复用同次打开或手动刷新的首批。轮询和写入回读都发新请求。 ---
    void poll(page === 1 ? firstPage.current ?? undefined : undefined)
    firstPage.current = null
    return () => { canceled = true; clearTimeout(timer) }
  }, [client, enabled, page, revision, refreshKey])

  useEffect(() => {
    if (!enabled || !supported || !client) { setSpecifications([]); setCatalogError(''); return }
    let active = true
    void client.specifications().then(result => {
      if (!active) return
      if (result.error) {
        setSpecifications([])
        setCatalogError(['not_found', 'unsupported'].includes(result.error.code) ? 'catalog_unsupported' : result.error.code)
      } else {
        setSpecifications(result.data.items)
        setCatalogError(result.data.items.length ? '' : 'empty_catalog')
      }
    }).catch(() => { if (active) { setSpecifications([]); setCatalogError('unavailable') } })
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
        const environment = result.data.environment
        if (input.action === 'create') {
          setPage(1)
          setItems(value => page === 1 ? [environment, ...value.filter(item => item.id !== environment.id)].slice(0, ENVIRONMENT_PAGE_SIZE) : [environment])
        } else {
          setItems(value => value.map(item => item.id === environment.id ? environment : item))
        }
        if (environment.machine_id) setMachineIds(value => new Set([...value, environment.machine_id!]))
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
  const initialListPending = enabled && !!client && !supported && !issue
  return { specifications, catalogError, canCreate, client, items, machineIds, machinesLoading, machinesIssue, page, setPage, supported, initialListPending, issue, actionIssue, clearActionIssue: () => setActionIssue(null), busy, change, refresh, canChange }
}
export type CloudComputersState = ReturnType<typeof useCloudComputers>
