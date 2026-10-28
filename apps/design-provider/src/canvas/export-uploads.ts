/**
 * [INPUT]: 依赖会话/画布身份、二进制分块或既有 Base64 调用及工作区安全目录。
 * [OUTPUT]: 分块落盘工程导出及本地音视频文件，完整验证后一次性消费；失败、取消和超时回收临时文件。
 * [POS]: 画布媒体传输边界，本地导入保留 30 MiB 限额，工程导出保留独立预算，不接受客户端文件路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import { closeSync, fstatSync, openSync, readSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RequestError } from '@agentclientprotocol/sdk'
import { CANVAS_EXPORT_CHUNK_BYTES, MAX_CANVAS_EXPORT_BYTES, type CanvasMediaUploadFormat } from '@monkeyai/protocol'
import { safeDirectory } from '../media/artifacts.ts'

type Location = { workspace: string; canvasId: string }
type Format = CanvasMediaUploadFormat
interface Upload extends Location {
  sessionId: string; format: Format; bytes: number; received: number
  directory: string; path: string; fd: number; timer: ReturnType<typeof setTimeout>
}
const invalid = () => RequestError.invalidParams({ reason: 'invalid_canvas_export_upload' })

export class CanvasExportUploads {
  private readonly uploads = new Map<string, Upload>()
  private readonly idleMs = 15 * 60_000

  begin(sessionId: string, location: Location, format: Format, bytes: number, purpose?: 'import'): string {
    if (purpose !== undefined && purpose !== 'import') throw invalid()
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_CANVAS_EXPORT_BYTES || !['mp4', 'webm', 'wav', 'mp3', 'm4a'].includes(format) || this.uploads.size >= 8) throw invalid()
    if (purpose === 'import' && bytes > 30 * 1024 * 1024) throw RequestError.invalidParams({ reason: 'canvas_media_too_large' })
    const workspace = realpathSync(location.workspace)
    const directory = safeDirectory(safeDirectory(safeDirectory(workspace, '.monkeyai'), 'media'), 'exports')
    const id = randomUUID(), path = join(directory, `${randomUUID()}.${format}`)
    const fd = openSync(path, 'wx+', 0o600)
    const timer = setTimeout(() => this.discard(id), this.idleMs)
    timer.unref?.()
    this.uploads.set(id, { ...location, workspace, sessionId, format, bytes, received: 0, directory, path, fd, timer })
    return id
  }

  append(sessionId: string, location: Location, id: string, offset: number, data: string): number {
    if (typeof data !== 'string' || !data || data.length > Math.ceil(CANVAS_EXPORT_CHUNK_BYTES / 3) * 4) throw invalid()
    const chunk = Buffer.from(data, 'base64')
    if (chunk.toString('base64') !== data) throw invalid()
    return this.appendBytes(sessionId, location, id, offset, chunk)
  }

  appendBytes(sessionId: string, location: Location, id: string, offset: number, chunk: Buffer): number {
    const upload = this.get(sessionId, location, id)
    if (!Number.isSafeInteger(offset) || offset !== upload.received || !Buffer.isBuffer(chunk) || !chunk.length || chunk.length > CANVAS_EXPORT_CHUNK_BYTES || upload.received + chunk.length > upload.bytes) throw invalid()
    try { writeFileSync(upload.fd, chunk) } catch (error) { this.discard(id); throw error }
    upload.received += chunk.length
    upload.timer.refresh()
    return upload.received
  }

  async consume<T>(sessionId: string, location: Location, id: string, kind: 'video' | 'audio', commit: (path: string) => Promise<T>, maxBytes = MAX_CANVAS_EXPORT_BYTES): Promise<T> {
    const upload = this.get(sessionId, location, id)
    if ((['wav', 'mp3', 'm4a'].includes(upload.format) ? 'audio' : 'video') !== kind || upload.received !== upload.bytes || fstatSync(upload.fd).size !== upload.bytes) throw invalid()
    if (upload.bytes > maxBytes) throw RequestError.invalidParams({ reason: 'canvas_media_too_large' })
    const header = Buffer.alloc(12)
    const length = readSync(upload.fd, header, 0, header.length, 0)
    const valid = upload.format === 'mp4' || upload.format === 'm4a' ? length >= 12 && header.subarray(4, 8).toString('ascii') === 'ftyp'
      : upload.format === 'webm' ? length >= 4 && header.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
        : upload.format === 'mp3' ? header.subarray(0, 3).toString('ascii') === 'ID3' || length >= 2 && header[0] === 0xff && (header[1]! & 0xe0) === 0xe0
          : length >= 12 && header.subarray(0, 4).toString('ascii') === 'RIFF' && header.subarray(8, 12).toString('ascii') === 'WAVE'
    if (!valid) { this.discard(id); throw invalid() }
    this.uploads.delete(id)
    clearTimeout(upload.timer)
    closeSync(upload.fd)
    try { return await commit(upload.path) } finally { this.removeFile(upload) }
  }

  cancel(sessionId: string, location: Location, id: string): void {
    if (!this.uploads.has(id)) return
    this.get(sessionId, location, id)
    this.discard(id)
  }

  private get(sessionId: string, location: Location, id: string): Upload {
    const upload = this.uploads.get(id)
    if (!upload || upload.sessionId !== sessionId || upload.workspace !== realpathSync(location.workspace) || upload.canvasId !== location.canvasId) throw invalid()
    return upload
  }

  private discard(id: string): void {
    const upload = this.uploads.get(id)
    if (!upload) return
    this.uploads.delete(id)
    clearTimeout(upload.timer)
    try { closeSync(upload.fd) } finally { this.removeFile(upload) }
  }

  private removeFile(upload: Upload): void {
    // 工作区可能在传输期间被修改；不沿被替换的父目录符号链接删除文件。
    try { if (realpathSync(upload.directory) === upload.directory) rmSync(upload.path, { force: true }) } catch { /* 已移走的临时目录不能安全清理。 */ }
  }
}
