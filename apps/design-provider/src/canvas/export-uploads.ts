/**
 * [INPUT]: 依赖会话/画布身份、本机二进制分块、既有 Base64 调用及 runtime 核验的上传引用及工作区安全目录。
 * [OUTPUT]: 分块落盘工程导出及本地音视频文件，完整验证后一次性消费；本机临时文件自行回收，远程槽位由 runtime 回收。
 * [POS]: 画布媒体传输边界，本地导入保留 30 MiB 限额，工程导出保留独立预算，不接受客户端文件路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { canvasCommandContext } from './command-context.ts'
import { randomUUID } from 'node:crypto'
import { closeSync, fstatSync, readdirSync, lstatSync, openSync, readSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join, extname } from 'node:path'
import { RequestError } from '@agentclientprotocol/sdk'
import { CANVAS_EXPORT_CHUNK_BYTES, MAX_CANVAS_EXPORT_BYTES, DESIGN_IMPORT_BYTES_MAX, type CanvasMediaUploadFormat } from '@monkeyai/protocol'
import { safeDirectory } from '../media/artifacts.ts'

type Location = { workspace: string; canvasId: string }
type Format = CanvasMediaUploadFormat
interface Upload extends Location {
  observer?: string; sessionId: string; format: Format; bytes: number; received: number
  directory: string; path: string; fd: number; timer: ReturnType<typeof setTimeout>
}
const invalid = () => RequestError.invalidParams({ reason: 'invalid_canvas_export_upload' })

export class CanvasExportUploads {
  private readonly uploads = new Map<string, Upload>()
  private readonly idleMs = 15 * 60_000

  begin(sessionId: string, location: Location, format: Format, bytes: number, purpose?: 'import'): string {
    if (purpose !== undefined && purpose !== 'import') throw invalid()
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_CANVAS_EXPORT_BYTES || !['mp4', 'webm', 'wav', 'mp3', 'm4a', 'png', 'jpeg', 'webp', 'gif', 'svg'].includes(format) || this.uploads.size >= 8) throw invalid()
    if (purpose === 'import' && bytes > DESIGN_IMPORT_BYTES_MAX) throw RequestError.invalidParams({ reason: 'canvas_media_too_large' })
    const workspace = realpathSync(location.workspace)
    const directory = safeDirectory(safeDirectory(safeDirectory(workspace, '.monkeyai'), 'media'), 'exports')
    // 仅清理本功能命名且已超过空闲期限的遗留文件，保留本进程活动上传。
    const active = new Set([...this.uploads.values()].map(upload => upload.path))
    for (const name of readdirSync(directory)) {
      if (!/^[a-f0-9-]{36}\.(?:mp4|webm|wav|mp3|m4a|png|jpeg|webp|gif|svg)$/.test(name)) continue
      const path = join(directory, name)
      if (active.has(path)) continue
      const info = lstatSync(path)
      if (info.isFile() && !info.isSymbolicLink() && Date.now() - info.mtimeMs > this.idleMs) rmSync(path, { force: true })
    }
    const id = randomUUID(), path = join(directory, `${randomUUID()}.${format}`)
    const fd = openSync(path, 'wx+', 0o600)
    const timer = setTimeout(() => this.discard(id), this.idleMs)
    timer.unref?.()
    this.uploads.set(id, { observer: canvasCommandContext.getStore()?.observer, ...location, workspace, sessionId, format, bytes, received: 0, directory, path, fd, timer })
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

  async consume<T>(sessionId: string, location: Location, id: string, kind: 'video' | 'audio' | 'image', commit: (path: string) => Promise<T>, maxBytes = MAX_CANVAS_EXPORT_BYTES): Promise<T> {
    const source = canvasCommandContext.getStore()?.uploads?.[id]
    const command = canvasCommandContext.getStore()
    let external: { fd: number; path: string; format: Format; bytes: number; received: number } | undefined
    if (source) {
      if (!command?.remote || command.sessionId !== sessionId || !['design-import', 'design-export'].includes(source.purpose) || !Number.isSafeInteger(source.size) || source.size <= 0 || source.size > (source.purpose === 'design-import' ? DESIGN_IMPORT_BYTES_MAX : MAX_CANVAS_EXPORT_BYTES) || !/^[a-f0-9-]{36}$/.test(id) || !source.path.startsWith(`.monkeyai/uploads/upload-${id}/content.`) || source.path.slice(`.monkeyai/uploads/upload-${id}/content.`.length).includes('/') || source.path.includes('\\')) throw invalid()
      const path = join(realpathSync(location.workspace), source.path), format = extname(path).slice(1) as Format
      if (!['mp4', 'webm', 'wav', 'mp3', 'm4a', 'png', 'jpeg', 'webp', 'gif', 'svg'].includes(format) || realpathSync(path) !== path) throw invalid()
      external = { fd: openSync(path, 'r'), path, format, bytes: source.size, received: source.size }
    } else if (command?.remote) throw invalid()
    const upload = external ?? this.get(sessionId, location, id)
    try {
      if ((['png', 'jpeg', 'webp', 'gif', 'svg'].includes(upload.format) ? 'image' : ['wav', 'mp3', 'm4a'].includes(upload.format) ? 'audio' : 'video') !== kind || upload.received !== upload.bytes || fstatSync(upload.fd).size !== upload.bytes) throw invalid()
      if (upload.bytes > maxBytes) throw RequestError.invalidParams({ reason: 'canvas_media_too_large' })
      const header = Buffer.alloc(12)
      const length = readSync(upload.fd, header, 0, header.length, 0)
      const valid = kind === 'image' ? true : upload.format === 'mp4' || upload.format === 'm4a' ? length >= 12 && header.subarray(4, 8).toString('ascii') === 'ftyp'
        : upload.format === 'webm' ? length >= 4 && header.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
          : upload.format === 'mp3' ? header.subarray(0, 3).toString('ascii') === 'ID3' || length >= 2 && header[0] === 0xff && (header[1]! & 0xe0) === 0xe0
            : length >= 12 && header.subarray(0, 4).toString('ascii') === 'RIFF' && header.subarray(8, 12).toString('ascii') === 'WAVE'
      if (!valid) { this.discard(id); throw invalid() }
      if (external) return await commit(external.path)
      const local = this.get(sessionId, location, id)
      this.uploads.delete(id)
      clearTimeout(local.timer)
      closeSync(local.fd)
      try { return await commit(local.path) } finally { this.removeFile(local) }
    } finally { if (external) closeSync(external.fd) }
  }

  cancel(sessionId: string, location: Location, id: string): void {
    if (!this.uploads.has(id)) return
    this.get(sessionId, location, id)
    this.discard(id)
  }

  status(sessionId: string, location: Location, id: string): { uploadId: string; receivedBytes: number; bytes: number } {
    const upload = this.get(sessionId, location, id)
    return { uploadId: id, receivedBytes: upload.received, bytes: upload.bytes }
  }

  private get(sessionId: string, location: Location, id: string): Upload {
    const upload = this.uploads.get(id)
    if (!upload || upload.observer !== canvasCommandContext.getStore()?.observer || upload.sessionId !== sessionId || upload.workspace !== realpathSync(location.workspace) || upload.canvasId !== location.canvasId) throw invalid()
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
