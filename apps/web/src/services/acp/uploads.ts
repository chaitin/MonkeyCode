/**
 * [INPUT]: 依赖可信 ACP 目标、宿主文件发送、上传记录与持久操作协调器。
 * [OUTPUT]: 上传附件或设计 Blob，保留同会话文件引用并逐块上报进度；已消费的设计来源跨重连回收，远程取消仍核对原设备。
 * [POS]: 选择附件到提交消息的流程；断线只保留恢复依据，不自动重放消息。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { FileAttachment, HostUploads, UploadProgress } from '@monkeyai/host-bridge'
import { deviceKey, ErrorCode, parseDeviceFileRef, parseDeviceIdentity, parseUploadSnapshot, uploadSourceId, UPLOAD_CHUNK_BYTES_MAX, type UploadPurpose, uploadFileLimit, type DeviceIdentity, type DeviceTarget, type QueueInputAttachment, type ReferencedAttachment, type SessionQueueRequest, type UploadSnapshot, type UploadSupport } from '@monkeyai/protocol'
import { host } from '@/services/host'
import { acknowledgeOperation, clientOperations, requestWithRecovery } from './operations'
import { IndexedUploadStorage, uploadKey, type ClientUpload, type UploadStorage } from './upload-storage'

interface Connection { abort: AbortController; agent: ClientContext; target: DeviceIdentity; support: UploadSupport | null }
/** 一条消息的附件上传进度：第 index 个（从 1 起）共 count 个待上传文件，当前文件已传 sent / total 字节 */
export interface AttachmentUploadProgress { index: number; count: number; sent: number; total: number }
type ProgressReport = (sent: number, total: number) => void
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const reason = (error: unknown): string => object(error) && object(error.data) && typeof error.data.reason === 'string' ? error.data.reason : error instanceof Error ? error.message : ''
function supportOf(value: unknown): UploadSupport | null {
  if (!object(value) || value.version !== 1 || !Number.isSafeInteger(value.maxFileBytes) || Number(value.maxFileBytes) < 1 || !Number.isSafeInteger(value.maxChunkBytes) || Number(value.maxChunkBytes) < 1 || Number(value.maxChunkBytes) > UPLOAD_CHUNK_BYTES_MAX || !Number.isSafeInteger(value.slotTtlSeconds)) return null
  return value as unknown as UploadSupport
}

export function queueAttachments(files: readonly FileAttachment[]): (QueueInputAttachment | ReferencedAttachment)[] {
  return files.map(file => ({ ...(file.fileRef ? { name: file.name, fileRef: file.fileRef } : { name: file.name, uri: file.uri }), ...(file.browserAnnotation ? { browserAnnotation: file.browserAnnotation } : {}) }))
}

export class ClientUploads {
  private connection: Connection | null = null
  private pending = new Map<string, Promise<ClientUpload>>()
  private used = new WeakMap<object, ClientUpload[]>()
  private listeners = new Set<() => void>()
  private availability = { remote: false, available: true }
  /** 正在经宿主发送的上传：宿主逐块通知时按 uploadId 找到要更新的进度回调 */
  private readonly transfers = new Map<string, (event: UploadProgress) => void>()
  constructor(private readonly native: HostUploads | undefined, private readonly storage: UploadStorage = new IndexedUploadStorage()) {
    native?.onProgress?.(event => this.transfers.get(event.uploadId)?.(event))
  }
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  getSnapshot = () => this.availability
  attach(agent: ClientContext, target: DeviceTarget | undefined, support: unknown): void {
    this.detach()
    const remote = target?.transport === 'relay'
    this.connection = remote ? { abort: new AbortController(), agent, target: parseDeviceIdentity({ serverId: target.serverId, userId: target.userId, machineId: target.machineId }), support: supportOf(support) } : null
    this.availability = { remote, available: !remote || Boolean(this.connection?.support && this.native) }
    for (const listener of this.listeners) listener()
  }
  detach(): void {
    this.connection?.abort.abort()
    this.connection = null
    this.pending.clear()
    this.availability = { ...this.availability, available: !this.availability.remote }
    for (const listener of this.listeners) listener()
  }
  private current(connection: Connection): void { if (this.connection !== connection) throw new Error(ErrorCode.deviceTargetChanged) }
  private checked(entry: ClientUpload, value: unknown): UploadSnapshot {
    const result = parseUploadSnapshot(value)
    if (result.uploadId !== entry.uploadId || result.purpose !== entry.purpose || result.sessionId !== entry.sessionId || result.size !== entry.size || result.sha256 !== entry.sha256 || result.name !== entry.name || deviceKey(result.target) !== deviceKey(entry.target)) throw new Error(ErrorCode.invalidUploadResponse)
    return result
  }

  private upload(connection: Connection, sessionId: string, uri: string, report: ProgressReport): Promise<ClientUpload> {
    const key = uploadKey(connection.target, sessionId, uri)
    const previous = this.pending.get(key)
    if (previous) return previous
    const task = this.run(connection, sessionId, uri, report).finally(() => { if (this.pending.get(key) === task) this.pending.delete(key) })
    this.pending.set(key, task)
    return task
  }

  private async run(connection: Connection, sessionId: string, uri: string, report: ProgressReport, purpose?: UploadPurpose, signal?: AbortSignal): Promise<ClientUpload> {
    const check = () => { this.current(connection); connection.abort.signal.throwIfAborted(); signal?.throwIfAborted() }
    check()
    if (!connection.support || !this.native) throw new Error(ErrorCode.uploadsUnavailable)
    uploadSourceId(uri)
    const source = await this.native.prepare(uri)
    const cancel = () => { void this.native?.cancel?.(source.sourceId).catch(() => {}) }
    const signals = [connection.abort.signal, ...(signal ? [signal] : [])]
    for (const value of signals) { value.addEventListener('abort', cancel, { once: true }); if (value.aborted) cancel() }
    try {
      check()
      const limit = purpose ? connection.support.design?.[purpose === 'design-import' ? 'importMaxBytes' : 'exportMaxBytes'] : connection.support.maxFileBytes
      if (!limit || source.size > Math.min(uploadFileLimit(purpose), limit)) throw new Error(ErrorCode.uploadTooLarge)
      report(0, source.size)
      const key = uploadKey(connection.target, sessionId, uri), entries = await this.storage.list(connection.target)
      check()
      let entry = entries.find(value => value.key === key)
      if (entry && (entry.purpose !== purpose || entry.name !== source.name || entry.size !== source.size || entry.sha256 !== source.sha256)) throw new Error(ErrorCode.uploadSourceChanged)
      let status: UploadSnapshot | undefined
      if (entry) {
        try { status = this.checked(entry, await connection.agent.request('_monkeyai/uploads/status', { sessionId, uploadId: entry.uploadId })) }
        catch (error) {
          if (!['upload_not_found', 'upload_expired'].includes(reason(error))) throw error
          if (entry.created) entry = undefined
        }
        check()
      }
      if (!entry) {
        if (entries.length >= 128) throw new Error(ErrorCode.uploadBusy)
        entry = { version: 1, ...(purpose ? { purpose } : {}), key, target: connection.target, sessionId, uri, uploadId: crypto.randomUUID(), name: source.name, size: source.size, sha256: source.sha256, created: false }
        await this.storage.put(entry)
      }
      check()
      if (!status) {
        status = this.checked(entry, await connection.agent.request('_monkeyai/uploads/create', { sessionId, uploadId: entry.uploadId, name: entry.name, size: entry.size, sha256: entry.sha256, ...(purpose ? { purpose } : {}) }))
        check()
      }
      entry = { ...entry, created: true }
      await this.storage.put(entry)
      check()
      let receipt: unknown
      if (status.state !== 'completed') {
        const { uploadId } = entry
        report(status.offset, source.size)
        this.transfers.set(uploadId, event => { if (this.connection === connection && !signals.some(value => value.aborted) && event.sessionId === sessionId && event.offset <= source.size) report(event.offset, source.size) })
        try { await this.native.send({ sourceId: source.sourceId, sessionId, uploadId, offset: status.offset, chunkBytes: connection.support.maxChunkBytes }) }
        finally { this.transfers.delete(uploadId) }
        check()
        receipt = await requestWithRecovery(connection.agent, '_monkeyai/uploads/complete', { sessionId, uploadId: entry.uploadId })
        check()
        status = this.checked(entry, receipt)
        if (status.state !== 'completed') throw new Error(ErrorCode.invalidUploadResponse)
      }
      report(source.size, source.size)
      entry = { ...entry, completed: status }
      await this.storage.put(entry)
      check()
      if (receipt) await acknowledgeOperation(receipt)
      else {
        // 槽位快照已确认完成；只消费旧完成记录，不再提交一次完成操作。
        for (const operation of clientOperations.getSnapshot().entries) if (operation.method === '_monkeyai/uploads/complete' && operation.params.uploadId === entry.uploadId && operation.params.sessionId === sessionId && deviceKey(operation.target) === deviceKey(entry.target)) await clientOperations.forget(operation.operationId)
      }
      return entry
    } catch (error) { check(); throw error } finally { for (const value of signals) value.removeEventListener('abort', cancel); await this.native.release(source.sourceId).catch(() => {}) }
  }

  /** Blob 只逐块进入宿主，后续复用已有摘要、续传、完成查询与回收。 */
  async uploadBlob(agent: ClientContext, sessionId: string, blob: Blob, name: string, purpose: UploadPurpose, signal: AbortSignal): Promise<{ uploadId: string; dispose(): Promise<void> }> {
    const connection = this.connection, native = this.native
    if (!connection || connection.agent !== agent || !connection.support?.design || !native?.stageBegin || !native.stageAppend || !native.stageFinish) throw new Error(ErrorCode.uploadsUnavailable)
    const check = () => { this.current(connection); signal.throwIfAborted() }
    check()
    if (!blob.size || blob.size > uploadFileLimit(purpose)) throw new Error(ErrorCode.uploadTooLarge)
    const uri = await native.stageBegin({ name, size: blob.size, purpose })
    try {
      check()
      for (let offset = 0; offset < blob.size; offset += UPLOAD_CHUNK_BYTES_MAX) {
        const bytes = new Uint8Array(await blob.slice(offset, offset + UPLOAD_CHUNK_BYTES_MAX).arrayBuffer())
        check(); await native.stageAppend(uri, offset, bytes); check()
      }
      await native.stageFinish(uri); check()
      const entry = await this.run(connection, sessionId, uri, check, purpose, signal)
      check()
      return { uploadId: entry.uploadId, dispose: async () => {
        const current = this.connection
        // 已消费来源的回收不依赖旧连接存活；新连接只能取消同一设备的槽位。
        await Promise.allSettled([
          native.forget(uri), this.storage.remove(entry.key),
          ...(current && deviceKey(current.target) === deviceKey(entry.target) ? [current.agent.request('_monkeyai/uploads/cancel', { sessionId, uploadId: entry.uploadId })] : []),
        ])
      } }
    } catch (error) { await this.discard(uri); throw error }
  }

  /** 远程目标：把本机附件逐个上传后换成 uploadId；onProgress 按文件序号上报已传字节，供界面占位 */
  async prepare(agent: ClientContext, request: SessionQueueRequest, onProgress?: (progress: AttachmentUploadProgress) => void): Promise<SessionQueueRequest> {
    const connection = this.connection
    if (!connection) {
      if (this.availability.remote) throw new Error(ErrorCode.uploadsUnavailable)
      return request
    }
    if (connection.agent !== agent) throw new Error(ErrorCode.deviceTargetChanged)
    if ((request.action !== 'add' && request.action !== 'update') || !request.attachments?.length) return request
    const support = connection.support
    if (!support) throw new Error(ErrorCode.uploadsUnavailable)
    const checked: NonNullable<typeof request.attachments> = request.attachments.map(file => {
      if (file.fileRef) {
        if (support.fileReferences !== true) throw new Error(ErrorCode.uploadsUnavailable)
        const fileRef = parseDeviceFileRef(file.fileRef)
        if (deviceKey(fileRef) !== deviceKey(connection.target) || fileRef.sessionId !== request.sessionId) throw new Error(ErrorCode.deviceTargetChanged)
        return { fileRef, name: file.name, ...(file.browserAnnotation ? { browserAnnotation: file.browserAnnotation } : {}), ...(file.canvasNodeId ? { canvasNodeId: file.canvasNodeId } : {}) }
      }
      if (file.uploadId === undefined) uploadSourceId(file.uri)
      return file
    })
    const uploads: ClientUpload[] = [], attachments: NonNullable<typeof request.attachments> = []
    const count = checked.filter(file => !file.fileRef && file.uploadId === undefined).length
    for (const file of checked) {
      if (file.fileRef || file.uploadId !== undefined) { attachments.push(file); continue }
      const index = uploads.length + 1
      const entry = await this.upload(connection, request.sessionId, file.uri, (sent, total) => onProgress?.({ index, count, sent, total }))
      uploads.push(entry); attachments.push({ uploadId: entry.uploadId, name: entry.name, ...(file.browserAnnotation ? { browserAnnotation: file.browserAnnotation } : {}) })
    }
    this.current(connection)
    const prepared = { ...request, attachments }
    this.used.set(prepared, uploads)
    return prepared
  }

  async acknowledge(request: SessionQueueRequest): Promise<void> {
    const entries = this.used.get(request), connection = this.connection
    if (!entries || !connection) return
    this.used.delete(request)
    for (const entry of entries) {
      if (deviceKey(entry.target) !== deviceKey(connection.target)) return
      await Promise.allSettled([
        connection.agent.request('_monkeyai/uploads/cancel', { sessionId: entry.sessionId, uploadId: entry.uploadId }),
        this.native?.forget(entry.uri),
        this.storage.remove(entry.key),
      ])
    }
  }

  async discard(uri: string): Promise<void> {
    try { uploadSourceId(uri) } catch { return }
    if (!this.native || [...this.pending.keys()].some(key => (JSON.parse(key) as string[])[2] === uri)) return
    const connection = this.connection
    await this.native.forget(uri).catch(() => {})
    if (!connection) return
    const entries = await this.storage.list(connection.target).catch(() => [])
    if (this.connection !== connection) return
    for (const entry of entries) if (entry.uri === uri) await Promise.allSettled([
      connection.agent.request('_monkeyai/uploads/cancel', { sessionId: entry.sessionId, uploadId: entry.uploadId }),
      this.storage.remove(entry.key),
    ])
  }
}

export const clientUploads = new ClientUploads(host.uploads)
