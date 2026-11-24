/**
 * [INPUT]: 依赖当前账号、云电脑控制面客户端与轮询间隔。
 * [OUTPUT]: 设备页首屏和跨页身份索引共用第一批实例。提供首次列表等待状态。生命周期和升级回执原位更新当前行，随后从服务端刷新。后台按当前页实例检查新版，详情与更新面板的读取同步修正列表标志。
 * [POS]: 设备设置的云电脑状态。旧申请回执未知时保存原记录和新表单，等待用户选择。账号切换隔离迟到结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ENVIRONMENT_PAGE_SIZE, ENVIRONMENT_POLL_MS, ENVIRONMENT_MAX_BACKOFF_MS, type CloudEnvironment, type EnvironmentIssue, type EnvironmentResult, type EnvironmentRuntime, type EnvironmentSpecification } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'
import { environmentClient, type EnvironmentClient, type NewEnvironmentChange, type PendingEnvironmentChange } from '@/services/environments'

const RUNTIME_HINT_TTL_MS = 5 * 60_000

interface RuntimeHint {
  generation: number
  installed: string
  target: string
  requestedAt: number
  expires: number
}

export function hasRuntimeUpdate(info: EnvironmentRuntime | null | undefined): info is EnvironmentRuntime & { update_available: true } {
  return !!(info?.update_available && info.latest_version && info.operation?.status !== 'pending')
}

export function useCloudComputers(enabled: boolean, refreshKey: number) {
  const account = useAuth(state => state.account)
  const client = useMemo(() => account ? environmentClient({ serverUrl: account.server.url, userId: account.user.id }) : null, [account?.server.url, account?.user.id])
  const [items, setItems] = useState<CloudEnvironment[]>([])
  const [runtimeHints, setRuntimeHints] = useState<ReadonlyMap<string, RuntimeHint>>(new Map())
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
  const [legacyCreate, setLegacyCreate] = useState<{ input: Extract<NewEnvironmentChange, { action: 'create' }>; original: PendingEnvironmentChange } | null>(null)
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const alive = useRef(false)
  const sending = useRef(false)
  const readVersion = useRef(0)
  const firstPage = useRef<ReturnType<EnvironmentClient['list']> | null>(null)
  const checks = useMemo(() => new Map<string, RuntimeHint>(), [client, enabled, page, refreshKey])
  const recordRuntime = useCallback((row: CloudEnvironment, result: EnvironmentResult<EnvironmentRuntime> | null, requestedAt: number) => {
    const previous = checks.get(row.id)
    // --- 面板可与后台并发读取。以请求发起顺序保留状态，忽略迟到的旧结果。 ---
    if (previous && previous.requestedAt > requestedAt) return
    const info = result?.data
    const installed = row.runtime_version || info?.current_version
    if (!installed) return
    const target = hasRuntimeUpdate(info) ? info.latest_version : ''
    let ttl = RUNTIME_HINT_TTL_MS
    if (info?.operation?.status === 'pending') ttl = ENVIRONMENT_POLL_MS
    else if (!info && !['unsupported', 'not_found'].includes(result?.error?.code ?? '')) ttl = ENVIRONMENT_MAX_BACKOFF_MS
    checks.set(row.id, { generation: row.generation, installed, target, requestedAt, expires: Date.now() + ttl })
    if (previous?.target === target && previous.generation === row.generation && previous.installed === installed) return
    if (target || previous?.target) setRuntimeHints(new Map(checks))
  }, [checks])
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
    let scanning = false
    setRuntimeHints(new Map(checks))
    // --- 版本接口按实例返回宿主架构对应的发行版本。后台逐台读取，列表先显示。 ---
    const checkVersions = async (visible: CloudEnvironment[], version: number) => {
      if (scanning) return
      scanning = true
      try {
        for (const row of visible) {
          if (canceled || version !== readVersion.current) return
          if (!row.runtime_version || row.desired === 'deleted') continue
          const previous = checks.get(row.id)
          if (previous?.generation === row.generation && previous.installed === row.runtime_version && previous.expires > Date.now()) continue
          const requestedAt = performance.now()
          const info = await client.runtime(row.id).catch(() => null)
          if (canceled || version !== readVersion.current) return
          recordRuntime(row, info, requestedAt)
        }
      } finally { scanning = false }
    }
    const poll = async (initial?: ReturnType<EnvironmentClient['list']>) => {
      const version = readVersion.current
      let failure: EnvironmentIssue | null = null
      try {
        const result = await (initial ?? client.list(page))
        if (canceled || version !== readVersion.current) return
        failure = result.error ?? null
        if (result.data) {
          const visible = result.data.items.slice(0, ENVIRONMENT_PAGE_SIZE)
          setItems(visible); setSupported(true)
          void checkVersions(visible, version)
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
  }, [client, enabled, page, revision, refreshKey, checks, recordRuntime])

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
  const change = async (input: NewEnvironmentChange, decision?: PendingEnvironmentChange | 'separate'): Promise<boolean> => {
    const original = typeof decision === 'object' ? decision : undefined
    if (!client || sending.current || !(input.action === 'create' && !original ? canCreate : canChange)) return false
    readVersion.current++
    sending.current = true; setBusy(true); setActionIssue(null)
    try {
      const record = original ?? await client.prepare(input, decision === 'separate')
      if (!alive.current) return false
      if (!decision && input.action === 'create' && input.image_id && record.mutation.action === 'create' && !record.mutation.image_id) {
        setLegacyCreate({ input, original: record })
        return false
      }
      setLegacyCreate(null)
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
  const runtimeUpdateFor = (row: CloudEnvironment) => {
    const hint = runtimeHints.get(row.id)
    return !issue && row.desired !== 'deleted' && hint?.generation === row.generation && hint.installed === row.runtime_version ? hint.target : ''
  }
  const resolveLegacyCreate = (decision: 'recover' | 'separate') => legacyCreate
    ? change(legacyCreate.input, decision === 'separate' ? decision : legacyCreate.original)
    : Promise.resolve(false)
  const clearActionIssue = () => { setActionIssue(null); setLegacyCreate(null) }
  return { runtimeUpdateFor, recordRuntime, specifications, catalogError, canCreate, client, items, machineIds, machinesLoading, machinesIssue, page, setPage, supported, initialListPending, issue, actionIssue, clearActionIssue, legacyCreateName: legacyCreate?.input.name, resolveLegacyCreate, busy, change, refresh, canChange }
}
export type CloudComputersState = ReturnType<typeof useCloudComputers>
