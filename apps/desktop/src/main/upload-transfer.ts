/**
 * [INPUT]: 依赖已选择的本机快照、可信目标端点、Node 文件流和宿主网络实现。
 * [OUTPUT]: 提供文件摘要准备、有界分块发送、逐块进度回调及窗口销毁后的取消。
 * [POS]: Desktop 数据通道；沿用可信端点的 HTTP/HTTPS 协议，不接受 renderer 指定 URL 或连接凭据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { open, type FileHandle } from 'node:fs/promises'
import { deviceKey, ErrorCode, UPLOAD_CHUNK_BYTES_MAX, type DeviceIdentity, type RuntimeEndpoint } from '@monkeyai/protocol'
import type { UploadPreparedSource, UploadProgress, UploadSendRequest } from '@monkeyai/host-bridge'
import { UploadSelections } from './upload-selections.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SESSION = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/
const MAX_OPEN_FILES = 8
const SOURCE_IDLE_MS = 15 * 60 * 1000
interface Source { info: UploadPreparedSource; file: FileHandle; timer: ReturnType<typeof setTimeout>; running?: Promise<void>; binding?: string }
interface Options {
  target: DeviceIdentity
  selections: UploadSelections
  endpoint: () => Promise<RuntimeEndpoint>
  assertCurrent: () => void
  fetch: (url: string, options: RequestInit) => Promise<Response>
  /** 每块被执行设备确认后调用；只用于界面进度，抛错不影响传输 */
  progress?: (event: UploadProgress) => void
}

export class UploadTransfer {
  private readonly options: Options
  private readonly abort = new AbortController()
  private readonly sources = new Map<string, Source>()
  private preparing = 0
  constructor(options: Options) { this.options = options }

  private current(): void {
    if (this.abort.signal.aborted) throw new Error(ErrorCode.uploadSourceUnavailable)
    this.options.assertCurrent()
  }

  async prepare(uri: string): Promise<UploadPreparedSource> {
    this.current()
    if (this.sources.size + this.preparing >= MAX_OPEN_FILES) throw new Error(ErrorCode.uploadBusy)
    this.preparing++
    let file: FileHandle | undefined
    try {
      const record = await this.options.selections.resolve(this.options.target, uri)
      file = await open(this.options.selections.path(record), 'r').catch(() => { throw new Error(ErrorCode.uploadSourceUnavailable) })
      const stat = await file.stat()
      if (!stat.isFile() || stat.size !== record.size) throw new Error(ErrorCode.uploadSourceChanged)
      this.current()
      const info: UploadPreparedSource = { sourceId: randomUUID(), name: record.name, size: record.size, sha256: record.sha256 }
      const timer = setTimeout(() => { void this.release(info.sourceId) }, SOURCE_IDLE_MS)
      timer.unref?.()
      this.sources.set(info.sourceId, { info, file, timer })
      file = undefined
      return info
    } finally { this.preparing--; await file?.close() }
  }

  async send(request: UploadSendRequest): Promise<void> {
    this.current()
    if (!UUID.test(request.sourceId) || !UUID.test(request.uploadId) || !SESSION.test(request.sessionId) || !Number.isSafeInteger(request.offset) || request.offset < 0) throw new Error(ErrorCode.invalidUploadRequest)
    if (request.chunkBytes !== undefined && (!Number.isSafeInteger(request.chunkBytes) || request.chunkBytes < 1 || request.chunkBytes > UPLOAD_CHUNK_BYTES_MAX)) throw new Error(ErrorCode.invalidUploadRequest)
    const source = this.sources.get(request.sourceId)
    if (!source || request.offset > source.info.size) throw new Error(ErrorCode.uploadSourceUnavailable)
    const binding = JSON.stringify([request.sessionId, request.uploadId])
    if (source.binding && source.binding !== binding) throw new Error(ErrorCode.invalidUploadRequest)
    if (source.running) throw new Error(ErrorCode.uploadBusy)
    source.binding = binding
    clearTimeout(source.timer)
    const pending = this.transfer(source, request).finally(async () => { source.running = undefined; await this.release(request.sourceId) })
    source.running = pending
    await pending
  }

  private async transfer(source: Source, request: UploadSendRequest): Promise<void> {
    const buffer = Buffer.alloc(request.chunkBytes ?? UPLOAD_CHUNK_BYTES_MAX)
    let offset = request.offset
    while (offset < source.info.size) {
      this.current()
      const endpoint = await this.options.endpoint()
      this.current()
      if (!endpoint.target || endpoint.target.transport !== 'relay' || deviceKey(endpoint.target) !== deviceKey(this.options.target)) throw new Error(ErrorCode.deviceTargetChanged)
      const base = new URL(endpoint.httpBase)
      if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || !base.pathname.endsWith(`/api/v1/endpoints/${this.options.target.machineId}/proxy/`)) throw new Error(ErrorCode.invalidDeviceTicket)
      const length = Math.min(buffer.length, source.info.size - offset)
      let read = 0
      while (read < length) {
        const { bytesRead } = await source.file.read(buffer, read, length - read, offset + read)
        if (!bytesRead) throw new Error(ErrorCode.uploadSourceChanged)
        read += bytesRead
      }
      this.current()
      const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(35_000)])
      const response = await this.options.fetch(new URL(`uploads/${request.uploadId}`, base).href, {
        method: 'PUT', redirect: 'error', credentials: 'omit', cache: 'no-store', signal,
        headers: { Authorization: `Bearer ${endpoint.token}`, 'Content-Type': 'application/octet-stream', 'Upload-Session-ID': request.sessionId, 'Upload-Offset': String(offset) },
        body: buffer.subarray(0, length),
      }).catch(() => { this.current(); throw new Error(ErrorCode.uploadTransferFailed) })
      try {
        this.current()
        if (response.status === 409) throw new Error(ErrorCode.uploadOffsetMismatch)
        if (response.status !== 204) throw new Error(ErrorCode.uploadTransferFailed)
        if (response.headers.get('Upload-Offset') !== String(offset + length) || response.headers.get('Upload-Length') !== String(source.info.size) || response.headers.get('Upload-State') !== 'uploading') throw new Error(ErrorCode.invalidUploadResponse)
        offset += length
      } finally { await response.body?.cancel() }
      try { this.options.progress?.({ sourceId: request.sourceId, sessionId: request.sessionId, uploadId: request.uploadId, offset, size: source.info.size }) } catch { /* 进度只服务界面，监听器出错不影响传输 */ }
    }
    this.current()
  }

  async release(id: string): Promise<void> {
    const source = this.sources.get(id)
    if (!source || source.running) return
    this.sources.delete(id)
    clearTimeout(source.timer)
    await source.file.close()
  }

  async close(): Promise<void> {
    this.abort.abort()
    await Promise.allSettled([...this.sources.values()].flatMap(source => source.running ? [source.running] : []))
    await Promise.allSettled([...this.sources.keys()].map(id => this.release(id)))
  }
}
