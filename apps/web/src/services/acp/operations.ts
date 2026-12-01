/**
 * [INPUT]: 依赖操作存储、可信窗口目标、互斥取消目标和 ACP 请求函数。
 * [OUTPUT]: 串行保存并恢复操作终态；受理记录复用查询循环等待终态；提交前交付操作编号供进度关联；取消回执校验目标和结果；存储失败保留脱敏诊断。
 * [POS]: 控制端的操作恢复协调器。重连或存储恢复后按原操作编号查询。创建页可用已确认失败的错误对象签收对应记录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { CAPABILITY_INVOKE_METHOD, CAPABILITY_WRITE_MAX_BYTES, CAPABILITY_PENDING_MAX_BYTES, checkedCapabilityReceipt } from '@monkeyai/protocol'
import type { ClientContext } from '@agentclientprotocol/sdk'
import { deviceKey, ErrorCode, parseDeviceIdentity, parseUploadSnapshot, type CancellationTarget, type DeviceIdentity, type DeviceTarget, type OperationRecord, type OperationSupport } from '@monkeyai/protocol'
import { IndexedOperationStorage, operationKey, type ClientOperation, type CreationRecovery, type OperationStorage } from './operation-storage'
import { assertInteractionAnswerSize, assertRemoteAcpRequestSize, checkedResourceWriteReceipt, isResourceWriteMethod, isResourceWriteRequest, RESOURCE_WRITE_MAX_BYTES } from '@monkeyai/protocol'

type Request = (method: string, params: Record<string, unknown>) => Promise<unknown>
interface Connection { remote: boolean; target: DeviceIdentity; support: OperationSupport | null; request: Request }
export interface OperationSnapshot { entries: readonly ClientOperation[]; connected: boolean; error: string | null; storageError?: string }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const reason = (error: unknown): string => isObject(error) && isObject(error.data) && typeof error.data.reason === 'string' ? error.data.reason : error instanceof Error ? error.message : ErrorCode.outcomeUnknown
const failedCreates = new WeakSet<object>()
export const confirmedCreateFailure = (error: unknown) => isObject(error) && failedCreates.has(error)
const responseError = (error: { code?: number; message: string; data?: unknown }): Error => Object.assign(new Error(isObject(error.data) && typeof error.data.reason === 'string' ? error.data.reason : error.message), { code: error.code, data: error.data })
const cancelSlot = (params: Record<string, unknown>): string => {
  const meta = params._meta as Record<string, unknown> | undefined
  return meta?.preparationId ? `preparation:${String(meta.preparationId)}` : `execution:${String(meta?.executionId)}`
}
const slot = (entry: Pick<ClientOperation, 'method' | 'params'>): string => entry.method === CAPABILITY_INVOKE_METHOD ? `capability:${String(entry.params.server)}:${String(entry.params.sessionId)}:${String(entry.params.tool)}:${isObject(entry.params.arguments) && typeof entry.params.arguments.nodeId === 'string' ? entry.params.arguments.nodeId : 'canvas'}` : isResourceWriteMethod(entry.method) ? `resource:${entry.method}:${String(entry.params.kind ?? 'skill')}:${String(entry.params.id ?? 'new')}` : entry.method === 'session/new' ? 'new' : entry.method === '_monkeyai/uploads/complete' ? `upload:${String(entry.params.sessionId)}:${String(entry.params.uploadId)}` : entry.method === 'session/cancel' ? `cancel:${String(entry.params.sessionId)}:${cancelSlot(entry.params)}` : entry.method === 'session/delete' ? `delete:${String(entry.params.sessionId)}` : entry.method === '_monkeyai/sessions/delete' ? 'deleteMany' : entry.method === '_monkeyai/session/interaction/answer' ? `answer:${String(entry.params.sessionId)}:${String(entry.params.requestId)}:${String(entry.params.interactionVersion)}` : `${String(entry.params.action)}:${String(entry.params.sessionId)}${entry.params.action === 'sendNow' ? `:${String(entry.params.id)}` : ''}`

function supportOf(value: unknown): OperationSupport | null {
  if (!isObject(value) || value.version !== 1 || !Array.isArray(value.methods) || !value.methods.every(method => typeof method === 'string')) return null
  return { version: 1, methods: value.methods as string[], queueActions: Array.isArray(value.queueActions) ? value.queueActions.filter((action): action is 'add' | 'sendNow' => action === 'add' || action === 'sendNow') : [] }
}

export function checkedOperationRecord(expected: Pick<ClientOperation, 'operationId' | 'method' | 'target' | 'params' | 'sessionId'>, value: unknown): OperationRecord {
  const record = value as OperationRecord
  if (!isObject(value) || record.version !== 1 || record.operationId !== expected.operationId || record.method !== expected.method || deviceKey(record.target) !== deviceKey(expected.target) || !['accepted', 'running', 'completed', 'failed', 'outcome_unknown'].includes(record.state)) throw new Error(ErrorCode.invalidOperationResponse)
  if (expected.method === '_monkeyai/session/queue' && record.clientMessageId !== undefined && record.clientMessageId !== expected.params.id) throw new Error(ErrorCode.invalidOperationResponse)
  if (expected.sessionId && record.sessionId && expected.sessionId !== record.sessionId) throw new Error(ErrorCode.invalidOperationResponse)
  if (record.state === 'completed') {
    if (expected.method === CAPABILITY_INVOKE_METHOD) { checkedCapabilityReceipt(expected.params, record.result); return record }
    if (isResourceWriteMethod(expected.method)) { checkedResourceWriteReceipt(expected.method, expected.params, record.result); return record }
    if (expected.method === '_monkeyai/sessions/delete') {
      const result = record.result
      if (!isObject(result) || !Array.isArray(result.deleted) || !Array.isArray(result.failed) || !Array.isArray(expected.params.sessionIds)) throw new Error(ErrorCode.invalidOperationResponse)
      if (result.failed.some(value => !isObject(value) || typeof value.reason !== 'string')) throw new Error(ErrorCode.invalidOperationResponse)
      const requested = new Set(expected.params.sessionIds as string[]), seen = new Set<string>()
      const identities = [...result.deleted, ...result.failed.map(value => isObject(value) ? value.sessionId : null)]
      for (const id of identities) {
        if (typeof id !== 'string' || !requested.has(id) || seen.has(id)) throw new Error(ErrorCode.invalidOperationResponse)
        seen.add(id)
      }
      if (seen.size !== requested.size) throw new Error(ErrorCode.invalidOperationResponse)
      return record
    }
    if (!isObject(record.result) || typeof record.result.sessionId !== 'string' || !record.result.sessionId || record.result.sessionId !== record.sessionId) throw new Error(ErrorCode.invalidOperationResponse)
    if (expected.method === '_monkeyai/session/queue' && (record.clientMessageId !== expected.params.id || record.result.clientMessageId !== expected.params.id || record.result.action !== expected.params.action)) throw new Error(ErrorCode.invalidOperationResponse)
    if (expected.method === '_monkeyai/session/interaction/answer' && (record.result.answerId !== expected.params.answerId || record.result.requestId !== expected.params.requestId || record.result.interactionVersion !== expected.params.interactionVersion || record.result.state !== 'resolved')) throw new Error(ErrorCode.invalidOperationResponse)
    if (expected.method === 'session/delete' && record.result.deleted !== true) throw new Error(ErrorCode.invalidOperationResponse)
    if (expected.method === 'session/cancel') checkedCancellationResult(expected, record.result)
    if (expected.method === '_monkeyai/uploads/complete') checkedUploadResult(expected, record.result)
  }
  if ((record.state === 'failed' || record.state === 'outcome_unknown') && (!isObject(record.error) || typeof record.error.code !== 'number' || typeof record.error.message !== 'string')) throw new Error(ErrorCode.invalidOperationResponse)
  return record
}

function checkedCancellationResult(expected: Pick<ClientOperation, 'params'>, result: unknown): void {
  const meta = expected.params._meta
  if (!isObject(meta) || !isObject(result) || result.sessionId !== expected.params.sessionId) throw new Error(ErrorCode.invalidOperationResponse)
  const key = meta.preparationId ? 'preparationId' : 'executionId'
  if (typeof meta[key] !== 'string' || result[key] !== meta[key] || typeof result.matched !== 'boolean' || typeof result.stopped !== 'boolean' || (!result.matched && result.stopped)) throw new Error(ErrorCode.invalidOperationResponse)
}

function checkedUploadResult(expected: Pick<ClientOperation, 'target' | 'params'>, result: unknown): void {
  const upload = parseUploadSnapshot(result)
  if (upload.state !== 'completed' || upload.uploadId !== expected.params.uploadId || upload.sessionId !== expected.params.sessionId || deviceKey(upload.target) !== deviceKey(expected.target)) throw new Error(ErrorCode.invalidUploadResponse)
}

export class ClientOperations {
  private connection: Connection | null = null
  private ready: Promise<void> = Promise.resolve()
  private entries = new Map<string, ClientOperation>()
  private listeners = new Set<() => void>()
  private results = new WeakMap<object, Pick<ClientOperation, 'operationId' | 'key'>>()
  private snapshot: OperationSnapshot = { entries: [], connected: false, error: null }
  private timer: ReturnType<typeof setTimeout> | undefined
  private refreshing: Promise<void> | null = null
  private starting: Promise<unknown> = Promise.resolve()
  private saving: Promise<void> = Promise.resolve()
  private dismissed = new Set<string>()
  private readonly storage: OperationStorage

  constructor(storage: OperationStorage = new IndexedOperationStorage()) { this.storage = storage }
  getSnapshot = (): OperationSnapshot => this.snapshot
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }

  private publish(error = this.snapshot.error, storageError = error ? this.snapshot.storageError : undefined): void {
    this.snapshot = { entries: [...this.entries.values()].sort((a, b) => a.createdAt - b.createdAt), connected: this.connection !== null, error, ...(storageError ? { storageError } : {}) }
    for (const listener of this.listeners) listener()
  }

  private restoreEntries(entries: ClientOperation[]): void {
    this.entries = new Map(entries.map(entry => {
      const active = this.entries.get(entry.operationId)
      if (entry.state === 'pending' && active?.state === 'pending') return [entry.operationId, active]
      // 磁盘中的 pending 可能已送达执行端。只按原编号查询结果。
      const state = entry.state === 'pending' ? 'outcome_unknown' : entry.state
      return [entry.operationId, { ...entry, state, needsAttention: true }]
    }))
    this.publish(null)
  }

  attach(target: DeviceTarget, support: unknown, request: Request): Connection {
    this.detach()
    const connection = { remote: target.transport === 'relay', target: parseDeviceIdentity({ serverId: target.serverId, userId: target.userId, machineId: target.machineId }), support: supportOf(support), request }
    this.connection = connection
    this.entries.clear()
    this.publish(null)
    this.ready = this.storage.list(connection.target).then(entries => {
      if (this.connection !== connection) return
      this.restoreEntries(entries)
    }).catch(error => { this.storageFailed(connection, undefined, error) })
    void this.ready.then(() => { if (this.connection === connection) void this.refresh() })
    return connection
  }

  detach(): void {
    this.connection = null
    this.refreshing = null
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    for (const [id, entry] of this.entries) this.entries.set(id, { ...entry, ...(entry.state === 'pending' ? { state: 'outcome_unknown' as const } : {}), needsAttention: true })
    this.publish()
  }

  private storageFailed(connection: Connection | null, fallback?: ClientOperation, cause?: unknown): void {
    if (this.connection !== connection) return
    if (fallback && !this.dismissed.has(fallback.key)) this.entries.set(fallback.operationId, fallback)
    const details = isObject(cause) && typeof cause.message === 'string' ? `${typeof cause.name === 'string' ? cause.name : 'Error'}: ${cause.message}`.replace(/[\r\n]+/g, ' ').slice(0, 512) : this.snapshot.storageError
    this.publish(ErrorCode.operationStorageUnavailable, details)
  }

  private save(entry: ClientOperation, connection: Connection | null): Promise<void> {
    const task = this.saving.catch(() => {}).then(async () => {
      if (this.dismissed.has(entry.key)) return
      const existing = this.entries.get(entry.operationId)
      if (existing?.key === entry.key && (existing.state === 'completed' || existing.state === 'failed') && existing.state !== entry.state) return
      await this.storage.put(entry)
      if (this.connection === connection && !this.dismissed.has(entry.key)) { this.entries.set(entry.operationId, entry); this.publish() }
    })
    this.saving = task
    return task
  }

  async execute(connection: Connection, method: ClientOperation['method'], params: Record<string, unknown>, context?: CreationRecovery, onPrepared?: (operationId: string) => void): Promise<unknown> {
    await this.ready
    if (this.connection !== connection) throw new Error(ErrorCode.deviceTargetChanged)
    if (this.snapshot.error) throw new Error(this.snapshot.error)
    if (!connection.support?.methods.includes(method) || (method === '_monkeyai/session/queue' && !connection.support.queueActions?.includes(params.action as 'add' | 'sendNow'))) throw new Error(ErrorCode.operationsUnavailable)
    if (isResourceWriteMethod(method) && !isResourceWriteRequest(method, params)) throw new Error(ErrorCode.resourceWritesUnavailable)
    if (method === '_monkeyai/session/interaction/answer') assertInteractionAnswerSize(params.response)
    let entry: ClientOperation | undefined
    // 串行完成本机受理，防止两个点击在异步持久化期间同时越过占位检查。
    const prepare = this.starting.catch(() => {}).then(async () => {
      if (this.connection !== connection) throw new Error(ErrorCode.deviceTargetChanged)
      if ([...this.entries.values()].some(current => slot(current) === slot({ method, params }) && current.state !== 'failed')) throw new Error(ErrorCode.operationPending)
      if (this.entries.size >= 64) throw new Error(ErrorCode.operationsBusy)
      const operationId = method === '_monkeyai/session/interaction/answer' && typeof params.answerId === 'string' && UUID.test(params.answerId) ? params.answerId : method === '_monkeyai/session/queue' && params.action === 'add' && typeof params.id === 'string' && UUID.test(params.id) ? params.id : crypto.randomUUID()
      if (this.entries.has(operationId) || this.dismissed.has(operationKey(connection.target, operationId))) throw new Error(ErrorCode.operationPending)
      const payload = clone({ ...params, _meta: { ...(isObject(params._meta) ? params._meta : {}), operationId } })
      if (!isResourceWriteMethod(method) && method !== CAPABILITY_INVOKE_METHOD) assertRemoteAcpRequestSize(method, payload)
      entry = { version: 1, key: operationKey(connection.target, operationId), operationId, target: connection.target, method, params: payload, ...(context ? { context: clone(context) } : {}), createdAt: Date.now(), state: 'pending', ...(typeof params.sessionId === 'string' ? { sessionId: params.sessionId } : {}) }
      const bytes = new TextEncoder().encode(JSON.stringify(entry)).length
      if (method === CAPABILITY_INVOKE_METHOD) {
        const requestBytes = new TextEncoder().encode(JSON.stringify({ method, params: payload })).byteLength
        const retained = [...this.entries.values()].filter(value => value.method === method).reduce((total, value) => total + new TextEncoder().encode(JSON.stringify(value)).byteLength, 0)
        if (requestBytes > CAPABILITY_WRITE_MAX_BYTES || bytes + retained > CAPABILITY_PENDING_MAX_BYTES) throw new Error('capability_write_too_large')
      } else if (isResourceWriteMethod(method)) {
        const retained = [...this.entries.values()].filter(value => isResourceWriteMethod(value.method)).reduce((total, value) => total + new TextEncoder().encode(JSON.stringify(value)).length, 0)
        if (bytes + retained > RESOURCE_WRITE_MAX_BYTES) throw new Error(ErrorCode.resourceWriteTooLarge)
      } else if (bytes > 2 * 1024 * 1024) throw new Error(ErrorCode.operationStorageUnavailable)
      try { await this.save(entry, connection) } catch (error) { this.storageFailed(connection, undefined, error); throw new Error(ErrorCode.operationStorageUnavailable) }
    })
    this.starting = prepare
    await prepare
    const pending = entry!
    if (this.connection !== connection) throw new Error(ErrorCode.deviceTargetChanged)
    onPrepared?.(pending.operationId)
    let waiting = false
    try {
      let result = await connection.request(method, pending.params)
      if (method === CAPABILITY_INVOKE_METHOD || method === '_monkeyai/uploads/complete' && isObject(result) && result.version === 1 && typeof result.state === 'string') {
        const record = checkedOperationRecord(pending, result)
        await this.save({ ...pending, state: record.state, sessionId: record.sessionId ?? pending.sessionId, result: record.result, error: record.error }, connection)
        waiting = true
        result = await this.awaitCompletion(pending.operationId, connection)
      }
      if (method === CAPABILITY_INVOKE_METHOD) checkedCapabilityReceipt(params, result)
      if (isResourceWriteMethod(method)) checkedResourceWriteReceipt(method, pending.params, result)
      if (method === 'session/cancel') checkedCancellationResult(pending, result)
      if (method === '_monkeyai/uploads/complete') checkedUploadResult(pending, result)
      if (this.connection !== connection) throw new Error(ErrorCode.deviceTargetChanged)
      const sessionId = isObject(result) && typeof result.sessionId === 'string' ? result.sessionId : pending.sessionId
      const completed = { ...pending, state: 'completed' as const, sessionId, result: method === '_monkeyai/session/queue' ? { sessionId, clientMessageId: params.id, action: params.action } : result }
      try { await this.save(completed, connection) } catch (error) { this.storageFailed(connection, completed, error) }
      if (this.connection !== connection) throw new Error(ErrorCode.outcomeUnknown)
      if (isObject(result)) this.results.set(result, { operationId: pending.operationId, key: pending.key })
      return result
    } catch (error) {
      if (this.connection !== connection) throw new Error(ErrorCode.outcomeUnknown)
      const unknown: ClientOperation = { ...pending, state: 'outcome_unknown', needsAttention: true, error: { message: reason(error) } }
      try { await this.save(unknown, connection) } catch (error) { this.storageFailed(connection, unknown, error) }
      await this.check(pending.operationId, connection)
      if (this.connection !== connection) throw new Error(ErrorCode.outcomeUnknown)
      const current = this.entries.get(pending.operationId)
      if (!waiting && (current?.state === 'accepted' || current?.state === 'running')) {
        const result = await this.awaitCompletion(pending.operationId, connection)
        if (isObject(result)) this.results.set(result, { operationId: pending.operationId, key: pending.key })
        return result
      }
      if (current?.state === 'completed') {
        const result = method === '_monkeyai/session/queue' ? await connection.request('_monkeyai/session/queue', { sessionId: current.sessionId, action: 'get' }) : current.result
        if (this.connection !== connection) throw new Error(ErrorCode.outcomeUnknown)
        if (isObject(result)) this.results.set(result, { operationId: pending.operationId, key: pending.key })
        return result
      }
      if (current?.state === 'failed' && current.error) throw this.failureReceipt(current, current.error)
      throw new Error(ErrorCode.outcomeUnknown)
    }
  }

  private failureReceipt(entry: ClientOperation, cause: NonNullable<ClientOperation['error']>): Error {
    const error = responseError(cause)
    if (entry.method === 'session/new') { failedCreates.add(error); this.results.set(error, { operationId: entry.operationId, key: entry.key }) }
    return error
  }

  private awaitCompletion(id: string, connection: Connection): Promise<unknown> {
    // 使用原协调器的查询循环；断线、未知结果和期限到达均不重发命令。
    return new Promise((resolve, reject) => {
      let stop = () => {}
      const timer = setTimeout(() => { stop(); reject(new Error(ErrorCode.outcomeUnknown)) }, 30 * 60_000)
      const inspect = () => {
        const entry = this.entries.get(id)
        if (this.connection === connection && entry && (entry.state === 'accepted' || entry.state === 'running')) return
        clearTimeout(timer); stop()
        if (this.connection !== connection) reject(new Error(ErrorCode.outcomeUnknown))
        else if (entry?.state === 'completed') resolve(entry.result)
        else if (entry?.state === 'failed' && entry.error) reject(this.failureReceipt(entry, entry.error))
        else reject(new Error(ErrorCode.outcomeUnknown))
      }
      stop = this.subscribe(inspect)
      inspect()
      if (this.connection === connection && ['accepted', 'running'].includes(this.entries.get(id)?.state ?? '')) void this.refresh()
    })
  }

  private async check(id: string, connection: Connection): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry || this.connection !== connection) return
    try {
      const value = await connection.request('_monkeyai/operations/get', { operationId: id })
      if (this.connection !== connection || !this.entries.has(id)) return
      const record = checkedOperationRecord(entry, value)
      const next = { ...entry, state: record.state, sessionId: record.sessionId ?? entry.sessionId, result: record.result, error: record.error }
      try { await this.save(next, connection) } catch (error) { this.storageFailed(connection, next, error) }
    } catch (error) {
      if (this.connection !== connection || !this.entries.has(id)) return
      if (isObject(error) && error.code === -32002) {
        try { await this.save({ ...entry, state: 'not_found' }, connection) } catch (error) { this.storageFailed(connection, undefined, error) }
      }
    }
  }

  refresh = (): Promise<void> => {
    if (this.refreshing) return this.refreshing
    const connection = this.connection
    if (!connection) return Promise.resolve()
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    const task = (async () => {
      await this.ready
      if (this.connection !== connection) return
      if (this.snapshot.error) {
        try {
          const entries = await this.storage.list(connection.target)
          if (this.connection !== connection) return
          this.restoreEntries(entries)
        } catch (error) { this.storageFailed(connection, undefined, error); return }
      }
      for (const entry of [...this.entries.values()]) {
        if (this.connection !== connection) return
        if (entry.state !== 'pending' && entry.state !== 'completed' && entry.state !== 'failed') await this.check(entry.operationId, connection)
      }
    })()
    this.refreshing = task
    void task.finally(() => {
      if (this.refreshing === task) this.refreshing = null
      if (this.connection === connection && [...this.entries.values()].some(entry => entry.state === 'accepted' || entry.state === 'running')) this.timer = setTimeout(() => { this.timer = undefined; void this.refresh() }, 2000)
    })
    return task
  }

  async forget(id: string): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry) return
    this.dismissed.add(entry.key)
    try { await this.storage.remove(entry.key) }
    catch (error) { this.dismissed.delete(entry.key); throw error }
    if (this.entries.get(id)?.key === entry.key) { this.entries.delete(id); this.publish(null) }
  }

  async acknowledge(result: unknown): Promise<void> {
    const receipt = isObject(result) ? this.results.get(result) : undefined, connection = this.connection
    if (receipt && this.entries.get(receipt.operationId)?.key === receipt.key) {
      try { await this.forget(receipt.operationId) } catch (error) { this.storageFailed(connection, undefined, error) }
    }
  }

  linkForkReceipt(connection: Connection | undefined, id: string, result: object) {
    const entry = this.entries.get(id)
    if (connection && connection === this.connection && entry?.method === 'session/new') this.results.set(result, { operationId: id, key: entry.key })
  }

  async recover(result: unknown): Promise<void> {
    const receipt = isObject(result) ? this.results.get(result) : undefined, connection = this.connection
    const entry = receipt ? this.entries.get(receipt.operationId) : undefined
    if (!entry || entry.key !== receipt?.key || this.dismissed.has(entry.key)) return
    const next = { ...entry, needsAttention: true }
    this.entries.set(entry.operationId, next); this.publish()
    try { await this.save(next, connection) } catch (error) { this.storageFailed(connection, undefined, error) }
  }

  async acknowledgeCreation(sessionId: string): Promise<void> {
    const connection = this.connection
    for (const entry of [...this.entries.values()]) if (entry.method === 'session/new' && entry.state === 'completed' && entry.sessionId === sessionId) {
      if (this.connection !== connection) return
      try { await this.forget(entry.operationId) } catch (error) { this.storageFailed(connection, undefined, error) }
    }
  }
}

export const clientOperations = new ClientOperations()
const agents = new WeakMap<ClientContext, Connection>()

export function attachOperations(agent: ClientContext, target: DeviceTarget | undefined, support: unknown, request: Request = (method, params) => agent.request(method, params)): void {
  if (!target || !supportOf(support)) return
  agents.set(agent, clientOperations.attach(target, support, request))
}

export async function confirmChatFork<T>(agent: ClientContext, operationId: string): Promise<T> {
  const connection = agents.get(agent)
  const receipt = await agent.request<OperationRecord>('_monkeyai/operations/get', { operationId })
  if (receipt?.version === 1 && receipt.operationId === operationId && receipt.method === 'session/new' && (!connection || deviceKey(receipt.target) === deviceKey(connection.target))) {
    if (receipt.state === 'completed' && isObject(receipt.result) && typeof receipt.sessionId === 'string' && receipt.sessionId.trim() && receipt.result.sessionId === receipt.sessionId) {
      clientOperations.linkForkReceipt(connection, operationId, receipt.result)
      return receipt.result as T
    }
    if (receipt.state === 'failed' && typeof receipt.error?.message === 'string' && typeof receipt.error.code === 'number') {
      const error = responseError(receipt.error); failedCreates.add(error); clientOperations.linkForkReceipt(connection, operationId, error); throw error
    }
  }
  throw new Error(ErrorCode.outcomeUnknown)
}

export async function requestWithRecovery<T>(agent: ClientContext, method: string, params: Record<string, unknown>, context?: CreationRecovery, onPrepared?: (operationId: string) => void): Promise<T> {
  const connection = agents.get(agent)
  if ((isResourceWriteMethod(method) || method === CAPABILITY_INVOKE_METHOD) && !connection) throw new Error(ErrorCode.resourceWritesUnavailable)
  const tracked = method === 'session/new' && !(isObject(params._meta) && params._meta.runOnce === true) || method === '_monkeyai/session/queue' && (params.action === 'add' || params.action === 'sendNow') || method === '_monkeyai/session/interaction/answer' || method === 'session/delete' || method === '_monkeyai/sessions/delete' || method === 'session/cancel' || method === '_monkeyai/uploads/complete' || isResourceWriteMethod(method) || method === CAPABILITY_INVOKE_METHOD
  if (!connection || !tracked || !connection.remote && method !== CAPABILITY_INVOKE_METHOD) {
    const meta = params._meta
    if (method !== 'session/new' || !isObject(meta) || !meta.chatFork || typeof meta.operationId !== 'string') return agent.request<T>(method, params)
    onPrepared?.(meta.operationId)
    try { return await agent.request<T>(method, params) } catch { return confirmChatFork<T>(agent, meta.operationId) }
  }
  return await clientOperations.execute(connection, method as ClientOperation['method'], params, context, onPrepared) as T
}

export const acknowledgeOperation = (result: unknown): Promise<void> => clientOperations.acknowledge(result)
export const recoverOperation = (result: unknown): Promise<void> => clientOperations.recover(result)

export async function cancelWithRecovery(agent: ClientContext, sessionId: string, target?: string | CancellationTarget | null): Promise<void> {
  if (!agents.get(agent)?.remote) { await agent.notify('session/cancel', { sessionId }); return }
  if (!target) throw new Error(ErrorCode.missingExecutionId)
  const receipt = await requestWithRecovery(agent, 'session/cancel', { sessionId, _meta: typeof target === 'string' ? { executionId: target } : target })
  await acknowledgeOperation(receipt)
}
