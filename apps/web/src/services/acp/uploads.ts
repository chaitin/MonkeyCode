/**
 * [INPUT]: 依赖可信 ACP 目标、宿主文件发送、上传记录与持久操作协调器。
 * [OUTPUT]: 上传本机附件或保留同会话文件引用；消息受理后只回收本机上传源。
 * [POS]: 选择附件到提交消息的流程；断线只保留恢复依据，不自动重放消息。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { FileAttachment, HostUploads } from '@monkeyai/host-bridge'
import { deviceKey, ErrorCode, parseDeviceFileRef, parseDeviceIdentity, parseUploadSnapshot, uploadSourceId, UPLOAD_CHUNK_BYTES_MAX, UPLOAD_FILE_BYTES_MAX, type DeviceIdentity, type DeviceTarget, type QueueInputAttachment, type ReferencedAttachment, type SessionQueueRequest, type UploadSnapshot, type UploadSupport } from '@monkeyai/protocol'
import { host } from '@/services/host'
import { acknowledgeOperation, clientOperations, requestWithRecovery } from './operations'
import { IndexedUploadStorage, uploadKey, type ClientUpload, type UploadStorage } from './upload-storage'

interface Connection { agent: ClientContext; target: DeviceIdentity; support: UploadSupport | null }
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const reason = (error: unknown): string => object(error) && object(error.data) && typeof error.data.reason === 'string' ? error.data.reason : error instanceof Error ? error.message : ''
function supportOf(value: unknown): UploadSupport | null {
  if (!object(value) || value.version !== 1 || !Number.isSafeInteger(value.maxFileBytes) || Number(value.maxFileBytes) < 1 || !Number.isSafeInteger(value.maxChunkBytes) || Number(value.maxChunkBytes) < 1 || Number(value.maxChunkBytes) > UPLOAD_CHUNK_BYTES_MAX || !Number.isSafeInteger(value.slotTtlSeconds)) return null
  return value as unknown as UploadSupport
}

export function queueAttachments(files: readonly FileAttachment[]): (QueueInputAttachment | ReferencedAttachment)[] {
  return files.map(file => file.fileRef ? { name: file.name, fileRef: file.fileRef } : { name: file.name, uri: file.uri })
}

export class ClientUploads {
  private connection: Connection | null = null
  private pending = new Map<string, Promise<ClientUpload>>()
  private used = new WeakMap<object, ClientUpload[]>()
  private listeners = new Set<() => void>()
  private availability = { remote: false, available: true }
  constructor(private readonly native: HostUploads, private readonly storage: UploadStorage = new IndexedUploadStorage()) {}
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  getSnapshot = () => this.availability
  attach(agent: ClientContext, target: DeviceTarget | undefined, support: unknown): void {
    this.detach()
    const remote = target?.transport === 'relay'
    this.connection = remote ? { agent, target: parseDeviceIdentity({ serverId: target.serverId, userId: target.userId, machineId: target.machineId }), support: supportOf(support) } : null
    this.availability = { remote, available: !remote || Boolean(this.connection?.support && this.native) }
    for (const listener of this.listeners) listener()
  }
  detach(): void {
    this.connection = null
    this.pending.clear()
    this.availability = { ...this.availability, available: !this.availability.remote }
    for (const listener of this.listeners) listener()
  }
  private current(connection: Connection): void { if (this.connection !== connection) throw new Error(ErrorCode.deviceTargetChanged) }
  private checked(entry: ClientUpload, value: unknown): UploadSnapshot {
    const result = parseUploadSnapshot(value)
    if (result.uploadId !== entry.uploadId || result.sessionId !== entry.sessionId || result.size !== entry.size || result.sha256 !== entry.sha256 || result.name !== entry.name || deviceKey(result.target) !== deviceKey(entry.target)) throw new Error(ErrorCode.invalidUploadResponse)
    return result
  }

  private upload(connection: Connection, sessionId: string, uri: string): Promise<ClientUpload> {
    const key = uploadKey(connection.target, sessionId, uri)
    const previous = this.pending.get(key)
    if (previous) return previous
    const task = this.run(connection, sessionId, uri).finally(() => { if (this.pending.get(key) === task) this.pending.delete(key) })
    this.pending.set(key, task)
    return task
  }

  private async run(connection: Connection, sessionId: string, uri: string): Promise<ClientUpload> {
    this.current(connection)
    if (!connection.support || !this.native) throw new Error(ErrorCode.uploadsUnavailable)
    uploadSourceId(uri)
    const source = await this.native.prepare(uri)
    try {
      this.current(connection)
      if (source.size > Math.min(UPLOAD_FILE_BYTES_MAX, connection.support.maxFileBytes)) throw new Error(ErrorCode.uploadTooLarge)
      const key = uploadKey(connection.target, sessionId, uri), entries = await this.storage.list(connection.target)
      this.current(connection)
      let entry = entries.find(value => value.key === key)
      if (entry && (entry.name !== source.name || entry.size !== source.size || entry.sha256 !== source.sha256)) throw new Error(ErrorCode.uploadSourceChanged)
      let status: UploadSnapshot | undefined
      if (entry) {
        try { status = this.checked(entry, await connection.agent.request('_monkeyai/uploads/status', { sessionId, uploadId: entry.uploadId })) }
        catch (error) {
          if (!['upload_not_found', 'upload_expired'].includes(reason(error))) throw error
          if (entry.created) entry = undefined
        }
        this.current(connection)
      }
      if (!entry) {
        if (entries.length >= 128) throw new Error(ErrorCode.uploadBusy)
        entry = { version: 1, key, target: connection.target, sessionId, uri, uploadId: crypto.randomUUID(), name: source.name, size: source.size, sha256: source.sha256, created: false }
        await this.storage.put(entry)
      }
      this.current(connection)
      if (!status) {
        status = this.checked(entry, await connection.agent.request('_monkeyai/uploads/create', { sessionId, uploadId: entry.uploadId, name: entry.name, size: entry.size, sha256: entry.sha256 }))
        this.current(connection)
      }
      entry = { ...entry, created: true }
      await this.storage.put(entry)
      this.current(connection)
      let receipt: unknown
      if (status.state !== 'completed') {
        await this.native.send({ sourceId: source.sourceId, sessionId, uploadId: entry.uploadId, offset: status.offset, chunkBytes: connection.support.maxChunkBytes })
        this.current(connection)
        receipt = await requestWithRecovery(connection.agent, '_monkeyai/uploads/complete', { sessionId, uploadId: entry.uploadId })
        this.current(connection)
        status = this.checked(entry, receipt)
        if (status.state !== 'completed') throw new Error(ErrorCode.invalidUploadResponse)
      }
      entry = { ...entry, completed: status }
      await this.storage.put(entry)
      this.current(connection)
      if (receipt) await acknowledgeOperation(receipt)
      else {
        // 槽位快照已确认完成；只消费旧完成记录，不再提交一次完成操作。
        for (const operation of clientOperations.getSnapshot().entries) if (operation.method === '_monkeyai/uploads/complete' && operation.params.uploadId === entry.uploadId && operation.params.sessionId === sessionId && deviceKey(operation.target) === deviceKey(entry.target)) await clientOperations.forget(operation.operationId)
      }
      return entry
    } finally { await this.native.release(source.sourceId).catch(() => {}) }
  }

  async prepare(agent: ClientContext, request: SessionQueueRequest): Promise<SessionQueueRequest> {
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
        return { fileRef, name: file.name }
      }
      if (file.uploadId === undefined) uploadSourceId(file.uri)
      return file
    })
    const uploads: ClientUpload[] = [], attachments: NonNullable<typeof request.attachments> = []
    for (const file of checked) {
      if (file.fileRef || file.uploadId !== undefined) { attachments.push(file); continue }
      const entry = await this.upload(connection, request.sessionId, file.uri)
      uploads.push(entry); attachments.push({ uploadId: entry.uploadId, name: entry.name })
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
        this.native.forget(entry.uri),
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
