/**
 * [INPUT]: 依赖账号 RPC、云环境协议和严格提交的 IndexedDB 记录库。
 * [OUTPUT]: 提供账号查询、全量设备身份索引和变更恢复；合并同键在途请求，确定代次冲突结束恢复。
 * [POS]: 云电脑控制面服务；当前渲染进程内的发送与记录提交不依赖页面生命周期，未知结果保留原请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MONKEYAI_METHODS as M, ENVIRONMENT_PAGE_SIZE, isEnvironmentMutation, type CloudEnvironment, type EnvironmentMutation, type EnvironmentScope, type EnvironmentOperation, type EnvironmentPage, type EnvironmentReceipt, type EnvironmentResult } from '@monkeyai/protocol'
import { requestAccount } from '@/services/account'
import { RecordDatabase } from '@/services/acp/record-database'

export interface PendingEnvironmentChange { key: string; scope: EnvironmentScope; mutation: EnvironmentMutation; attempted: boolean }
export type NewEnvironmentChange = { action: 'create'; name: string } | { action: 'start' | 'stop' | 'delete'; id: string; generation: number }
const database = new RecordDatabase('monkeyai-environments', 'requests', 'environment_storage_unavailable')
const inFlight = new Map<string, { record: PendingEnvironmentChange; task: Promise<EnvironmentResult<EnvironmentReceipt>> }>()

export function environmentClient(scope: EnvironmentScope) {
  const owner = { serverUrl: scope.serverUrl.replace(/\/+$/, ''), userId: scope.userId }
  const scopeKey = JSON.stringify(owner)
  const key = (mutation: EnvironmentMutation) => JSON.stringify([scopeKey, mutation.request_key])
  const query = <T>(method: string, params: object) => requestAccount<EnvironmentResult<T>>(method, { ...params, ...owner })
  return {
    list: (page: number) => query<EnvironmentPage<CloudEnvironment>>(M.environmentsList.name, { page, page_size: ENVIRONMENT_PAGE_SIZE }),
    async machineIds(signal: AbortSignal): Promise<EnvironmentResult<string[]>> {
      const ids = new Set<string>()
      const pageSize = 100
      for (let page = 1; ; page++) {
        if (signal.aborted) throw new Error('aborted')
        const result = await query<EnvironmentPage<CloudEnvironment>>(M.environmentsList.name, { page, page_size: pageSize })
        if (signal.aborted) throw new Error('aborted')
        if (result.error) return result
        for (const item of result.data.items) if (item.machine_id) ids.add(item.machine_id)
        if (result.data.items.length < pageSize) return { data: [...ids] }
      }
    },
    get: (id: string) => query<CloudEnvironment>(M.environmentsGet.name, { id }),
    operations: (id: string, page: number) => query<EnvironmentPage<EnvironmentOperation>>(M.environmentsOperations.name, { id, page, page_size: ENVIRONMENT_PAGE_SIZE }),
    async pending(): Promise<PendingEnvironmentChange[]> {
      const records = await database.list()
      return records.filter((value): value is PendingEnvironmentChange => {
        if (!value || typeof value !== 'object') throw new Error('environment_storage_unavailable')
        const record = value as PendingEnvironmentChange
        if (typeof record.scope?.serverUrl !== 'string' || typeof record.scope?.userId !== 'string') throw new Error('environment_storage_unavailable')
        if (record.scope.serverUrl !== owner.serverUrl || record.scope.userId !== owner.userId) return false
        if (!isEnvironmentMutation(record.mutation) || typeof record.attempted !== 'boolean' || record.key !== key(record.mutation)) throw new Error('environment_storage_unavailable')
        return true
      })
    },
    async prepare(input: NewEnvironmentChange): Promise<PendingEnvironmentChange> {
      const mutation: EnvironmentMutation = { ...input, request_key: crypto.randomUUID() }
      if (!isEnvironmentMutation(mutation)) throw new Error('invalid_environment_input')
      const record = { key: key(mutation), scope: owner, mutation, attempted: false }
      await database.put(record)
      return record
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
        let result: EnvironmentResult<EnvironmentReceipt>
        try { result = await query<EnvironmentReceipt>(M.environmentsChange.name, record.mutation) }
        catch { return { data: null, error: { code: 'unavailable', uncertain: true } } }
        if (result.error) {
          // 后端先查原键记录再查代次；确定代次冲突说明旧请求未受理且不能再执行。
          const generationRejected = record.mutation.action !== 'create' && result.error.code === 'generation_conflict' && !result.error.uncertain
          if ((recovering && !generationRejected) || result.error.code === 'idempotency_conflict') return { data: null, error: { ...result.error, uncertain: true } }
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
