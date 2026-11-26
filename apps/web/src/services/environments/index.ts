/**
 * [INPUT]: 依赖账号 RPC、云环境协议和严格提交的 IndexedDB 记录库。
 * [OUTPUT]: 读取规格、镜像、授权宿主和运行时。云设备身份索引区分首批不支持和续页失败。创建优先复用精确匹配的请求，其次交回已尝试的旧无镜像申请供用户恢复。
 * [POS]: 云电脑控制面服务；请求键按账号隔离，服务端回执决定实例状态。镜像读取保留鉴权与传输错误，旧 runtime 缺少镜像查询方法时沿用旧创建。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MONKEYAI_METHODS as M, ENVIRONMENT_PAGE_SIZE, isEnvironmentMutation, type EnvironmentCatalog, type EnvironmentImage, type EnvironmentHost, type EnvironmentRuntime, type EnvironmentSelection, type CloudEnvironment, type EnvironmentMutation, type EnvironmentScope, type EnvironmentOperation, type EnvironmentPage, type EnvironmentReceipt, type EnvironmentResult } from '@monkeyai/protocol'
import { requestAccount } from '@/services/account'
import { RecordDatabase } from '@/services/acp/record-database'

export interface PendingEnvironmentChange { key: string; scope: EnvironmentScope; mutation: EnvironmentMutation; attempted: boolean }
export type NewEnvironmentChange =
  | ({ action: 'create'; name: string } & EnvironmentSelection)
  | { action: 'upgrade'; id: string; generation: number; version: string }
  | { action: 'start' | 'stop' | 'delete'; id: string; generation: number }
const database = new RecordDatabase('monkeyai-environments', 'requests', 'environment_storage_unavailable')
const inFlight = new Map<string, { record: PendingEnvironmentChange; task: Promise<EnvironmentResult<EnvironmentReceipt>> }>()

function sameChange(saved: EnvironmentMutation, input: NewEnvironmentChange): boolean {
  if (saved.action === 'create' && input.action === 'create') {
    if (saved.name !== input.name || saved.image_id !== input.image_id) return false
    // --- 无规格的旧申请先按原键核对，已受理的申请不会重复扣费。 ---
    return !saved.specification_id || (saved.specification_id === input.specification_id &&
      saved.specification_version === input.specification_version && saved.host_id === input.host_id)
  }
  if (saved.action === 'create' || input.action === 'create' || saved.action !== input.action) return false
  return saved.id === input.id && saved.generation === input.generation &&
    (input.action !== 'upgrade' || (saved.action === 'upgrade' && saved.version === input.version))
}

export function environmentClient(scope: EnvironmentScope) {
  const owner = { serverUrl: scope.serverUrl.replace(/\/+$/, ''), userId: scope.userId }
  const scopeKey = JSON.stringify(owner)
  const key = (mutation: EnvironmentMutation) => JSON.stringify([scopeKey, mutation.request_key])
  const query = async <T>(method: string, params: object, missingMethod?: EnvironmentResult<T>): Promise<EnvironmentResult<T>> => {
    try { return await requestAccount<EnvironmentResult<T>>(method, { ...params, ...owner }) }
    catch (error) {
      const unsupported = typeof error === 'object' && error !== null && 'code' in error && error.code === -32601
      if (unsupported && missingMethod) return missingMethod
      return { data: null, error: { code: unsupported ? 'unsupported' : 'unavailable', uncertain: !unsupported && method === M.environmentsChange.name } }
    }
  }
  const list = (page: number, pageSize = ENVIRONMENT_PAGE_SIZE) =>
    query<EnvironmentPage<CloudEnvironment>>(M.environmentsList.name, { page, page_size: pageSize })
  return {
    list,
    specifications: () => query<EnvironmentCatalog>(M.environmentsSpecifications.name, {}),
    images: () => query<EnvironmentImage[] | null>(M.environmentsImages.name, {}, { data: null }),
    runtime: (id: string) => query<EnvironmentRuntime>(M.environmentsRuntime.name, { id }),
    async hosts(signal: AbortSignal): Promise<EnvironmentResult<EnvironmentHost[]>> {
      const hosts = new Map<string, EnvironmentHost>()
      const pageSize = 100
      for (let page = 1; !signal.aborted; page++) {
        const result = await query<EnvironmentPage<EnvironmentHost>>(M.environmentsHosts.name, { page, page_size: pageSize })
        if (result.error) return result
        for (const host of result.data.items) hosts.set(host.id, host)
        if (result.data.items.length < pageSize) return { data: [...hosts.values()] }
      }
      throw new Error('aborted')
    },
    async machineIds(signal: AbortSignal, firstPage: ReturnType<typeof list>): Promise<EnvironmentResult<string[]>> {
      const ids = new Set<string>()
      let result = await firstPage
      for (;;) {
        if (signal.aborted) throw new Error('aborted')
        if (result.error) return result
        for (const item of result.data.items) if (item.machine_id) ids.add(item.machine_id)
        if (result.data.items.length < result.data.page_size) return { data: [...ids] }
        result = await list(result.data.page + 1, result.data.page_size)
        // --- 首批已确认云目录存在，续页缺失表示索引不完整，不能按旧服务端放行。 ---
        if (result.error?.code === 'unsupported') result = { data: null, error: { code: 'unavailable', uncertain: false } }
      }
    },
    get: (id: string) => query<CloudEnvironment>(M.environmentsGet.name, { id }),
    operations: (id: string, page: number) => query<EnvironmentPage<EnvironmentOperation>>(M.environmentsOperations.name, { id, page, page_size: ENVIRONMENT_PAGE_SIZE }),
    async prepare(input: NewEnvironmentChange, separate = false): Promise<PendingEnvironmentChange> {
      const mutation: EnvironmentMutation = { ...input, request_key: crypto.randomUUID() }
      if (!isEnvironmentMutation(mutation) || (input.action === 'create' && !input.specification_id)) throw new Error('invalid_environment_input')
      const record = { key: key(mutation), scope: owner, mutation, attempted: false }
      const matches = (candidate: NewEnvironmentChange, attemptedOnly = false) => (value: unknown): value is PendingEnvironmentChange => {
        const row = value as Partial<PendingEnvironmentChange> | null
        if (row?.scope?.userId !== owner.userId || row.scope.serverUrl !== owner.serverUrl ||
            !isEnvironmentMutation(row.mutation) || !sameChange(row.mutation, candidate)) return false
        if (row.key !== key(row.mutation) || typeof row.attempted !== 'boolean') throw new Error('environment_storage_unavailable')
        return !attemptedOnly || row.attempted
      }
      const pendingDefault = !separate && input.action === 'create' && input.image_id
        ? matches({ ...input, image_id: undefined }, true) : undefined
      return database.findOrPut(record, matches(input), pendingDefault)
    },
    async send(record: PendingEnvironmentChange): Promise<EnvironmentResult<EnvironmentReceipt>> {
      if (record.scope.serverUrl !== owner.serverUrl || record.scope.userId !== owner.userId || !isEnvironmentMutation(record.mutation) || record.key !== key(record.mutation)) throw new Error('account_changed')
      // --- 页面重开仍共享原发送；落盘和删除也必须属于同一任务。 ---
      const existing = inFlight.get(record.key)
      if (existing) {
        try { return await existing.task }
        finally { record.attempted = existing.record.attempted }
      }
      const task = (async (): Promise<EnvironmentResult<EnvironmentReceipt>> => {
        const recovering = record.attempted
        await database.put({ ...record, attempted: true })
        record.attempted = true
        const result = await query<EnvironmentReceipt>(M.environmentsChange.name, record.mutation)
        if (result.error) {
          // --- 服务端先查创建键，再校验规格、调度宿主和预扣积分。 ---
          const mutation = record.mutation
          const rejected = !result.error.uncertain && (mutation.action === 'create'
            ? ['specification_changed', 'specification_unavailable', 'image_unavailable', 'image_architecture_mismatch', 'configuration_unavailable', 'runtime_network_required',
                'capacity_unavailable', 'host_unavailable', 'host_access_denied', 'billing_unavailable', 'insufficient_credits'].includes(result.error.code)
              || (!mutation.specification_id && result.error.code === 'invalid_request')
            : result.error.code === 'generation_conflict')
          if ((recovering && !rejected) || result.error.code === 'idempotency_conflict') return { data: null, error: { ...result.error, uncertain: true } }
        }
        if (!result.error || !result.error.uncertain) await database.remove(record.key)
        return result
      })().finally(() => { inFlight.delete(record.key) })
      inFlight.set(record.key, { record, task })
      return task
    },
  }
}
export type EnvironmentClient = ReturnType<typeof environmentClient>
