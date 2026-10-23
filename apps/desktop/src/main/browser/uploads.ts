/**
 * [INPUT]: 依赖执行设备文件路径、会话存活谓词、文件系统和内容摘要。
 * [OUTPUT]: 提供 BrowserUploads 与 BrowserUploadLease，暂存并校验文件；页面选中的副本保留到撤权。
 * [POS]: 浏览器上传的文件边界；暂存到期、命令失败或撤权时回收，活跃租约延后删除；授权不跨进程恢复。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rm, rmdir, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { BROWSER_ID, BrowserControlError, type BrowserUploadFile, type BrowserUploadPath } from '@monkeyai/protocol/browser'

const FILE_LIMIT = 64 * 1024 * 1024
const STORE_LIMIT = 256 * 1024 * 1024
type Upload = { sessionId: string; grantId: string; path: string; digest: string; summary: BrowserUploadFile; leases: number; retired: boolean; source: 'staged' | 'path'; retained: boolean }
export interface BrowserUploadLease { files: BrowserUploadPath[]; retain(): void; release(): Promise<void> }

/** 原生选择与 Agent 路径上传共用快照、会话隔离和内容校验。 */
export class BrowserUploads {
  private root: string
  private alive: (sessionId: string) => boolean
  private files = new Map<string, Upload>()
  private writing: Promise<void> = Promise.resolve()
  private ready: Promise<void>
  private now: () => number
  constructor(root: string, alive: (sessionId: string) => boolean, now: () => number = Date.now) {
    this.root = root; this.alive = alive; this.now = now
    // Grants are never restored after a process restart. Their copies have no
    // remaining owner either; remove them before accepting any new upload.
    this.ready = this.cleanStartup()
    void this.ready.catch(() => {})
  }
  private async cleanStartup(): Promise<void> {
    const sessions = await readdir(this.root, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error })
    for (const session of sessions) if (BROWSER_ID.test(session.name) && session.isDirectory()) {
      await rm(join(this.root, session.name, 'uploads'), { recursive: true, force: true })
    }
  }
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const task = this.writing.then(async () => { await this.ready; return run() })
    this.writing = task.then(() => {}, () => {})
    return task
  }
  private check(sessionId: string): void { if (!BROWSER_ID.test(sessionId) || !this.alive(sessionId)) throw new BrowserControlError('session_deleted') }
  list(sessionId: string, grantId: string): BrowserUploadFile[] {
    return [...this.files.values()].filter(file => file.sessionId === sessionId && file.grantId === grantId && file.source === 'staged' && !file.retired && file.summary.expiresAt > this.now()).map(file => ({ ...file.summary }))
  }
  stage(sessionId: string, grantId: string, paths: string[], current: () => void): Promise<BrowserUploadFile[]> {
    return this.serial(async () => { await this.sweep(); return this.stageBatch(sessionId, grantId, paths, current) })
  }
  private async bytes(): Promise<number> {
    let total = 0
    for (const session of await readdir(this.root, { withFileTypes: true }).catch(() => [])) {
      if (!BROWSER_ID.test(session.name) || !session.isDirectory()) continue
      const directory = join(this.root, session.name, 'uploads')
      if ((await lstat(directory).catch(() => null))?.isSymbolicLink()) throw new BrowserControlError('invalid_upload_directory')
      for (const id of await readdir(directory).catch(() => [])) {
        if (!BROWSER_ID.test(id)) continue
        for (const name of await readdir(join(directory, id)).catch(() => [])) total += (await stat(join(directory, id, name))).size
      }
    }
    return total
  }
  private async stageBatch(sessionId: string, grantId: string, paths: string[], current: () => void): Promise<BrowserUploadFile[]> {
    this.check(sessionId); current()
    if (!BROWSER_ID.test(grantId)) throw new BrowserControlError('upload_not_granted')
    if (!paths.length || paths.length > 10 || this.list(sessionId, grantId).length + paths.length > 10) throw new BrowserControlError('upload_file_limit')
    let used = await this.bytes()
    const prepared: Upload[] = [], directories: string[] = []
    try {
      for (const source of paths) {
        this.check(sessionId); current()
        const input = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
        try {
          const before = await input.stat()
          if (!before.isFile() || before.size > FILE_LIMIT || used + before.size > STORE_LIMIT) throw new BrowserControlError('upload_file_limit')
          const name = basename(source)
          if (!name || name.length > 255 || /[\x00-\x1f]/.test(name)) throw new BrowserControlError('invalid_upload_file')
          const id = randomUUID(), directory = join(this.root, sessionId, 'uploads', id), destination = join(directory, name)
          for (const part of [this.root, join(this.root, sessionId), join(this.root, sessionId, 'uploads')]) {
            await mkdir(part, { recursive: true, mode: 0o700 })
            const info = await lstat(part)
            if (!info.isDirectory() || info.isSymbolicLink()) throw new BrowserControlError('invalid_upload_directory')
            this.check(sessionId); current()
          }
          await mkdir(directory, { mode: 0o700 })
          directories.push(directory)
          this.check(sessionId); current()
          const output = await open(destination, 'wx', 0o600), hash = createHash('sha256')
          let bytes = 0
          try {
            const buffer = Buffer.alloc(64 * 1024)
            while (true) {
              this.check(sessionId); current()
              const { bytesRead } = await input.read(buffer)
              if (!bytesRead) break
              bytes += bytesRead
              if (bytes > before.size || bytes > FILE_LIMIT) throw new BrowserControlError('upload_file_changed')
              hash.update(buffer.subarray(0, bytesRead))
              let offset = 0
              while (offset < bytesRead) offset += (await output.write(buffer, offset, bytesRead - offset)).bytesWritten
            }
            const after = await input.stat()
            if (bytes !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new BrowserControlError('upload_file_changed')
            await output.sync()
          } finally { await output.close() }
          this.check(sessionId); current()
          used += bytes
          prepared.push({ sessionId, grantId, path: destination, digest: hash.digest('hex'), leases: 0, retired: false, source: 'staged', retained: false, summary: { id, name, size: bytes, expiresAt: this.now() + 15 * 60_000 } })
        } finally { await input.close() }
      }
      this.check(sessionId); current()
      for (const file of prepared) this.files.set(file.summary.id, file)
      return prepared.map(file => ({ ...file.summary }))
    } catch (error) {
      await Promise.all(directories.map(directory => rm(directory, { recursive: true, force: true })))
      if (!this.alive(sessionId)) {
        await rmdir(join(this.root, sessionId, 'uploads')).catch(() => {})
        await rmdir(join(this.root, sessionId)).catch(() => {})
      }
      throw error
    }
  }
  async acquirePaths(sessionId: string, grantId: string, paths: string[], current: () => void): Promise<BrowserUploadLease> {
    if (paths.some(path => !isAbsolute(path) || path.includes('\0'))) throw new BrowserControlError('invalid_upload_file')
    const staged = await this.stage(sessionId, grantId, paths, current)
    let lease: BrowserUploadLease | undefined
    try {
      lease = await this.acquire(sessionId, grantId, staged.map(file => file.id))
      current()
      // 命令失败时回收；文件已交给页面时，由 retain 将生命周期交给页面授权。
      for (const file of staged) { const entry = this.files.get(file.id); if (entry) entry.source = 'path' }
      return lease
    } catch (error) {
      for (const file of staged) { const entry = this.files.get(file.id); if (entry) entry.retired = true }
      await lease?.release()
      await this.collect()
      throw error
    }
  }
  acquire(sessionId: string, grantId: string, ids: string[]): Promise<BrowserUploadLease> {
    return this.serial(() => this.acquireBatch(sessionId, grantId, ids))
  }
  private async acquireBatch(sessionId: string, grantId: string, ids: string[]): Promise<BrowserUploadLease> {
    this.check(sessionId)
    if (!ids.length || ids.length > 10 || new Set(ids).size !== ids.length) throw new BrowserControlError('invalid_upload_file')
    const selected = ids.map(id => {
      const file = this.files.get(id)
      if (!file || file.sessionId !== sessionId || file.grantId !== grantId || file.source !== 'staged' || file.retired || file.summary.expiresAt <= this.now()) throw new BrowserControlError('upload_not_granted')
      return file
    })
    for (const file of selected) file.leases++
    try {
      for (const file of selected) {
        const input = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
        try {
          const details = await input.stat()
          if (!details.isFile() || details.size !== file.summary.size || details.size > FILE_LIMIT) throw new BrowserControlError('upload_file_changed')
          const hash = createHash('sha256'), buffer = Buffer.alloc(64 * 1024)
          let bytes = 0
          while (true) { const { bytesRead } = await input.read(buffer); if (!bytesRead) break; bytes += bytesRead; if (bytes > FILE_LIMIT) throw new BrowserControlError('upload_file_changed'); hash.update(buffer.subarray(0, bytesRead)) }
          if (bytes !== file.summary.size || hash.digest('hex') !== file.digest) throw new BrowserControlError('upload_file_changed')
        } finally { await input.close() }
        this.check(sessionId)
        if (file.retired || file.summary.expiresAt <= this.now()) throw new BrowserControlError('upload_not_granted')
      }
    } catch (error) { for (const file of selected) file.leases--; await this.sweep(); throw error }
    let released = false
    return {
      files: selected.map(file => ({ path: file.path, name: file.summary.name, size: file.summary.size })),
      retain: () => {
        if (released) return
        for (const file of selected) if (!file.retired) file.retained = true
      },
      release: () => {
        if (released) return Promise.resolve()
        released = true
        return this.serial(async () => { for (const file of selected) file.leases--; await this.sweep() })
      },
    }
  }
  forget(sessionId?: string, grantId?: string): void {
    for (const file of this.files.values()) if ((!sessionId || file.sessionId === sessionId) && (!grantId || file.grantId === grantId)) file.retired = true
    void this.collect().catch(() => {}) // A later collection or stage retries failed deletions.
  }
  collect(): Promise<void> { return this.serial(() => this.sweep()) }
  private async sweep(): Promise<void> {
    for (const [id, file] of this.files) {
      if (file.leases || !file.retired && (file.retained || file.source === 'staged' && file.summary.expiresAt > this.now())) continue
      file.retired = true
      await rm(dirname(file.path), { recursive: true, force: true })
      this.files.delete(id)
    }
  }
}
