/**
 * [INPUT]: 依赖共享记录数据库的严格事务和完整设备身份。
 * [OUTPUT]: 提供控制端待确认操作及同会话单段/多段引用快照的持久读写；失败时不返回空记录冒充成功。
 * [POS]: 当前窗口的操作恢复存储；分区由宿主隔离，记录仍显式包含完整目标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { deviceKey, ErrorCode, parseDeviceIdentity, type DeviceIdentity, type OperationState, isMessageQuote, isMessageQuotes, messageQuotes, type MessageQuote } from '@monkeyai/protocol'
import type { FileAttachment } from '@monkeyai/host-bridge'
import { RecordDatabase } from './record-database'
import { isResourceWriteMethod, isResourceWriteRequest, type ResourceWriteMethod } from '@monkeyai/protocol'

export interface CreationRecovery {
  text: string
  attachments: FileAttachment[]
  messageId: string
  quote?: MessageQuote
  quotes?: MessageQuote[]
}

export interface ClientOperation {
  version: 1
  key: string
  operationId: string
  target: DeviceIdentity
  method: 'session/new' | 'session/cancel' | 'session/delete' | '_monkeyai/sessions/delete' | '_monkeyai/session/queue' | '_monkeyai/session/interaction/answer' | '_monkeyai/uploads/complete' | ResourceWriteMethod | '_monkeyai/capabilities/invoke'
  params: Record<string, unknown>
  context?: CreationRecovery
  createdAt: number
  state: OperationState | 'pending' | 'not_found'
  sessionId?: string
  result?: unknown
  error?: { code?: number; message: string; data?: unknown }
  needsAttention?: boolean
}

export interface OperationStorage {
  list(target: DeviceIdentity): Promise<ClientOperation[]>
  put(entry: ClientOperation): Promise<void>
  remove(key: string): Promise<void>
}

export const operationKey = (target: DeviceIdentity, id: string): string => JSON.stringify([deviceKey(target), id])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const STATES = new Set(['pending', 'accepted', 'running', 'completed', 'failed', 'outcome_unknown', 'not_found'])

function checked(value: unknown): ClientOperation {
  if (!value || typeof value !== 'object') throw new Error(ErrorCode.operationStorageUnavailable)
  const entry = value as ClientOperation
  const target = parseDeviceIdentity(entry.target)
  if (entry.version !== 1 || !UUID.test(entry.operationId) || entry.key !== operationKey(target, entry.operationId) || !STATES.has(entry.state) || !Number.isFinite(entry.createdAt) || !entry.params || typeof entry.params !== 'object' || Array.isArray(entry.params) || !['session/new', 'session/cancel', 'session/delete', '_monkeyai/sessions/delete', '_monkeyai/session/queue', '_monkeyai/session/interaction/answer', '_monkeyai/uploads/complete', '_monkeyai/capabilities/invoke'].includes(entry.method) && !isResourceWriteMethod(entry.method)) throw new Error(ErrorCode.operationStorageUnavailable)
  if (isResourceWriteMethod(entry.method) && !isResourceWriteRequest(entry.method, entry.params)) throw new Error(ErrorCode.operationStorageUnavailable)
  const meta = entry.params._meta as { operationId?: unknown } | undefined
  if (!meta || meta.operationId !== entry.operationId) throw new Error(ErrorCode.operationStorageUnavailable)
  if (entry.method === '_monkeyai/session/queue' && (typeof entry.params.sessionId !== 'string' || typeof entry.params.id !== 'string' || !['add', 'sendNow'].includes(String(entry.params.action)))) throw new Error(ErrorCode.operationStorageUnavailable)
  if (entry.method === 'session/delete' && typeof entry.params.sessionId !== 'string') throw new Error(ErrorCode.operationStorageUnavailable)
  if (entry.method === '_monkeyai/uploads/complete' && (typeof entry.params.sessionId !== 'string' || typeof entry.params.uploadId !== 'string' || !UUID.test(entry.params.uploadId))) throw new Error(ErrorCode.operationStorageUnavailable)
  if (entry.method === 'session/cancel') {
    const cancel = meta as Record<string, unknown>, execution = Object.hasOwn(cancel, 'executionId'), preparation = Object.hasOwn(cancel, 'preparationId')
    const target = preparation ? cancel.preparationId : cancel.executionId
    if (typeof entry.params.sessionId !== 'string' || execution === preparation || typeof target !== 'string' || !UUID.test(target)) throw new Error(ErrorCode.operationStorageUnavailable)
  }
  if (entry.method === '_monkeyai/sessions/delete' && (!Array.isArray(entry.params.sessionIds) || !entry.params.sessionIds.length || !entry.params.sessionIds.every(id => typeof id === 'string'))) throw new Error(ErrorCode.operationStorageUnavailable)
  if (entry.method === '_monkeyai/session/interaction/answer' && (typeof entry.params.sessionId !== 'string' || typeof entry.params.requestId !== 'string' || entry.params.answerId !== entry.operationId || typeof entry.params.interactionVersion !== 'string' || !UUID.test(entry.params.interactionVersion))) throw new Error(ErrorCode.operationStorageUnavailable)
  if (entry.context && (typeof entry.context.text !== 'string' || !Array.isArray(entry.context.attachments) || !UUID.test(entry.context.messageId))) throw new Error(ErrorCode.operationStorageUnavailable)
  if (entry.context?.quote !== undefined && (!isMessageQuote(entry.context.quote) || entry.context.quote.sessionId !== entry.sessionId)) throw new Error(ErrorCode.operationStorageUnavailable)
  if (entry.context?.quotes !== undefined && (!isMessageQuotes(entry.context.quotes) || entry.context.quote !== undefined || messageQuotes(entry.context).some(quote => quote.sessionId !== entry.sessionId))) throw new Error(ErrorCode.operationStorageUnavailable)
  return { ...entry, target }
}

export class IndexedOperationStorage implements OperationStorage {
  private readonly database = new RecordDatabase('monkeyai-operations', 'pending', ErrorCode.operationStorageUnavailable)
  async list(target: DeviceIdentity): Promise<ClientOperation[]> {
    return (await this.database.list()).map(checked).filter(entry => deviceKey(entry.target) === deviceKey(target))
  }
  async put(entry: ClientOperation): Promise<void> { await this.database.put(checked(entry)) }
  async remove(key: string): Promise<void> { await this.database.remove(key) }
}
