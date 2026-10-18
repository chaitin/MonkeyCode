/**
 * [INPUT]: 依赖原生选择的文件、账号目录、设备身份和流式磁盘读写。
 * [OUTPUT]: 保存按目标隔离的附件快照，返回不含本机路径的引用并支持重启恢复。
 * [POS]: 控制端的文件选择边界；远程草稿不能指定任意本机路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { extname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deviceKey, ErrorCode, parseDeviceIdentity, UPLOAD_FILE_BYTES_MAX, UPLOAD_SOURCE_PREFIX, uploadSourceId, type DeviceIdentity } from '@monkeyai/protocol'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SOURCE_TTL_MS = 30 * 24 * 60 * 60 * 1000
const MAX_SOURCES = 128
const MAX_SOURCE_BYTES = 512 * 1024 * 1024
const BUFFER_BYTES = 64 * 1024

export interface SelectedUpload {
  version: 1
  id: string
  target: DeviceIdentity
  name: string
  size: number
  sha256: string
  createdAt: number
}
interface FileSelection { name: string; uri: string; size?: number }

function extension(name: string): string {
  const value = extname(name)
  return /^\.[a-zA-Z0-9]{1,15}$/.test(value) ? value : '.bin'
}
function validName(name: unknown): name is string {
  return typeof name === 'string' && Boolean(name) && [...name].length <= 255 && !/[\/\\\p{Cc}\ud800-\udfff]/u.test(name) && name !== '.' && name !== '..'
}

export class UploadSelections {
  private readonly root: string
  private serial: Promise<unknown> = Promise.resolve()
  constructor(profile: string) { this.root = join(profile, 'controller', 'upload-sources') }

  private directory(id: string): string { return join(this.root, id) }
  path(record: SelectedUpload): string { return join(this.directory(record.id), 'content' + extension(record.name)) }

  private async read(id: string): Promise<SelectedUpload> {
    if (!UUID.test(id)) throw new Error(ErrorCode.uploadSourceUnavailable)
    const meta = join(this.directory(id), 'source.json')
    const info = await stat(meta)
    if (!info.isFile() || info.size > 16 * 1024) throw new Error(ErrorCode.uploadSourceUnavailable)
    const row = JSON.parse(await readFile(meta, 'utf8')) as SelectedUpload
    if (row.version !== 1 || row.id !== id || !validName(row.name) || !Number.isSafeInteger(row.size) || row.size < 0 || row.size > UPLOAD_FILE_BYTES_MAX || !/^[0-9a-f]{64}$/.test(row.sha256) || !Number.isSafeInteger(row.createdAt)) throw new Error(ErrorCode.uploadSourceUnavailable)
    return { ...row, target: parseDeviceIdentity(row.target) }
  }

  async resolve(target: DeviceIdentity, uri: unknown): Promise<SelectedUpload> {
    try {
      const record = await this.read(uploadSourceId(uri))
      if (deviceKey(record.target) !== deviceKey(target) || Date.now() - record.createdAt > SOURCE_TTL_MS) throw new Error(ErrorCode.uploadSourceUnavailable)
      return record
    } catch { throw new Error(ErrorCode.uploadSourceUnavailable) }
  }

  /** 调用方只传原生选择结果；快照完成和账号复核后才交给 renderer。 */
  remember(target: DeviceIdentity, files: FileSelection[], assertCurrent: () => void): Promise<FileSelection[]> {
    const task = this.serial.catch(() => {}).then(async () => {
      assertCurrent()
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      const current = await this.inventory()
      const created: SelectedUpload[] = []
      try {
        if (files.length + current.count > MAX_SOURCES) throw new Error(ErrorCode.uploadSourceQuota)
        let bytes = current.bytes
        for (const file of files) {
          assertCurrent()
          const record = await this.copy(target, file, MAX_SOURCE_BYTES - bytes, assertCurrent)
          created.push(record); bytes += record.size
        }
        assertCurrent()
        return created.map(record => ({ name: record.name, size: record.size, uri: UPLOAD_SOURCE_PREFIX + record.id }))
      } catch (error) {
        await Promise.all(created.map(record => rm(this.directory(record.id), { recursive: true, force: true })))
        throw error
      }
    })
    this.serial = task
    return task
  }

  private async inventory(): Promise<{ count: number; bytes: number }> {
    let count = 0, bytes = 0
    for (const entry of await readdir(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !UUID.test(entry.name)) continue
      let record: SelectedUpload
      try { record = await this.read(entry.name) }
      catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') { await rm(this.directory(entry.name), { recursive: true, force: true }); continue }
        throw new Error(ErrorCode.uploadSourceUnavailable)
      }
      if (Date.now() - record.createdAt > SOURCE_TTL_MS) {
        try { await rm(this.directory(record.id), { recursive: true, force: true }) }
        catch { count++; bytes += record.size }
      } else { count++; bytes += record.size }
    }
    return { count, bytes }
  }

  private async copy(target: DeviceIdentity, selection: FileSelection, remaining: number, assertCurrent: () => void): Promise<SelectedUpload> {
    if (!validName(selection.name)) throw new Error(ErrorCode.attachmentInvalidPaths)
    let path: string
    try {
      const url = new URL(selection.uri)
      if (url.protocol !== 'file:' || url.search || url.hash) throw new Error(ErrorCode.attachmentInvalidPaths)
      path = fileURLToPath(url)
    } catch { throw new Error(ErrorCode.attachmentInvalidPaths) }
    if (!isAbsolute(path) || path.includes('\0')) throw new Error(ErrorCode.attachmentInvalidPaths)
    const source = await open(path, 'r')
    const id = randomUUID(), directory = this.directory(id)
    try {
      const before = await source.stat()
      if (!before.isFile()) throw new Error(ErrorCode.attachmentNotFile)
      if (before.size > UPLOAD_FILE_BYTES_MAX) throw new Error(ErrorCode.uploadTooLarge)
      if (before.size > remaining) throw new Error(ErrorCode.uploadSourceQuota)
      const identity = parseDeviceIdentity({ serverId: target.serverId, userId: target.userId, machineId: target.machineId })
      const record: SelectedUpload = { version: 1, id, target: identity, name: selection.name, size: before.size, sha256: '', createdAt: Date.now() }
      await mkdir(directory, { mode: 0o700 })
      const destination = await open(this.path(record), 'wx', 0o600)
      try {
        const hash = createHash('sha256'), buffer = Buffer.alloc(BUFFER_BYTES)
        let offset = 0
        for (;;) {
          assertCurrent()
          const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, before.size - offset + 1), offset)
          if (!bytesRead) break
          if (offset + bytesRead > before.size) throw new Error(ErrorCode.uploadSourceChanged)
          const chunk = buffer.subarray(0, bytesRead)
          hash.update(chunk)
          let written = 0
          while (written < bytesRead) {
            const result = await destination.write(chunk, written, bytesRead - written)
            if (!result.bytesWritten) throw new Error(ErrorCode.uploadSourceUnavailable)
            written += result.bytesWritten
          }
          offset += bytesRead
        }
        const after = await source.stat()
        if (offset !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error(ErrorCode.uploadSourceChanged)
        record.sha256 = hash.digest('hex')
        await destination.sync()
      } finally { await destination.close() }
      assertCurrent()
      const temporary = join(directory, 'source.json.tmp')
      const meta = await open(temporary, 'wx', 0o600)
      try { await meta.writeFile(JSON.stringify(record)); await meta.sync() } finally { await meta.close() }
      await rename(temporary, join(directory, 'source.json'))
      return record
    } catch (error) {
      await rm(directory, { recursive: true, force: true })
      throw error
    } finally { await source.close() }
  }

  async forget(target: DeviceIdentity, uri: string): Promise<void> {
    const record = await this.resolve(target, uri)
    await rm(this.directory(record.id), { recursive: true, force: true })
  }
}
