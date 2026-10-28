/**
 * [INPUT]: 依赖浏览器操作协议、按账号提供的存储根目录和 BrowserUploads。
 * [OUTPUT]: 提供 BrowserOperationStore，保存操作日志、截图、快照、会话浏览器选择和删除标记。
 * [POS]: BrowserService 的持久化边界；未完成操作恢复为未知结果，删除标记阻止会话复活。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { BROWSER_ID, BrowserControlError, type BrowserArtifact, type BrowserArtifactContent, type BrowserOperation, type BrowserWireResult } from '@monkeyai/protocol/browser'
import { BrowserUploads } from './uploads.ts'

export type BrowserConnectionPreference = { kind: 'builtin' } | { kind: 'external'; installationId: string }
export interface BrowserOperationRecord { operation: BrowserOperation; hash: string; epoch: string; generation: number }
export class BrowserOperationStore {
  readonly uploads: BrowserUploads
  private root: string
  private sessions = new Map<string, Map<string, BrowserOperationRecord>>()
  private deleted = new Set<string>()
  private retired = false
  constructor(root: string) {
    this.root = root
    this.uploads = new BrowserUploads(join(root, 'sessions'), sessionId => !this.retired && !this.deleted.has(sessionId))
    const tombstones = join(root, 'deleted.jsonl')
    if (existsSync(tombstones)) for (const line of readFileSync(tombstones, 'utf8').split('\n')) {
      if (!BROWSER_ID.test(line)) continue
      this.deleted.add(line)
      try { rmSync(this.directory(line), { recursive: true, force: true }) } catch { /* Retry tombstones at the next startup. */ }
    }
  }
  private directory(sessionId: string): string {
    if (!BROWSER_ID.test(sessionId)) throw new BrowserControlError('invalid_session_id')
    return join(this.root, 'sessions', sessionId)
  }
  private records(sessionId: string): Map<string, BrowserOperationRecord> {
    let records = this.sessions.get(sessionId)
    if (records) return records
    records = new Map()
    const log = join(this.directory(sessionId), 'operations.jsonl')
    if (existsSync(log)) {
      const bytes = readFileSync(log), complete = bytes.lastIndexOf(10) + 1
      if (complete !== bytes.length) truncateSync(log, complete)
      for (const line of bytes.subarray(0, complete).toString('utf8').split('\n')) {
        if (!line) continue
        try {
          const record = JSON.parse(line) as BrowserOperationRecord
          if (record.operation.sessionId !== sessionId || !BROWSER_ID.test(record.operation.toolCallId)) continue
          if (!record.operation.endedAt) { record.operation.outcome = 'unknown'; record.operation.error = { code: 'outcome_unknown', message: 'Execution was interrupted before its result was recorded.', recovery: 'Check the page before repeating any interaction.' } }
          records.set(record.operation.toolCallId, record)
        } catch { /* A crash may leave an incomplete final record. Earlier durable intents remain. */ }
      }
    }
    this.sessions.set(sessionId, records)
    return records
  }
  get(sessionId: string, toolCallId: string): BrowserOperationRecord | undefined {
    if (this.retired || this.deleted.has(sessionId)) return undefined
    if (!BROWSER_ID.test(toolCallId)) throw new BrowserControlError('invalid_tool_call_id')
    const record = this.records(sessionId).get(toolCallId)
    return record && structuredClone(record)
  }
  readConnection(sessionId: string): BrowserConnectionPreference | undefined {
    if (this.retired || this.deleted.has(sessionId)) return undefined
    try {
      const value = JSON.parse(readFileSync(join(this.directory(sessionId), 'connection.json'), 'utf8'))
      if (value?.kind === 'builtin') return { kind: 'builtin' }
      if (value?.kind === 'external' && typeof value.installationId === 'string' && BROWSER_ID.test(value.installationId)) return { kind: 'external', installationId: value.installationId }
    } catch { /* A missing preference uses the live conversation, then the built-in browser. */ }
    return undefined
  }
  writeConnection(sessionId: string, preference: BrowserConnectionPreference): void {
    if (this.retired || this.deleted.has(sessionId)) throw new BrowserControlError('session_deleted')
    if (JSON.stringify(this.readConnection(sessionId)) === JSON.stringify(preference)) return
    const directory = this.directory(sessionId), file = join(directory, 'connection.json'), temp = file + '.tmp'
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    try { writeFileSync(temp, JSON.stringify(preference), { mode: 0o600 }); renameSync(temp, file) }
    finally { rmSync(temp, { force: true }) }
  }
  save(record: BrowserOperationRecord): void {
    const { sessionId, toolCallId } = record.operation
    if (this.retired || this.deleted.has(sessionId)) throw new BrowserControlError('session_deleted')
    if (!BROWSER_ID.test(toolCallId)) throw new BrowserControlError('invalid_tool_call_id')
    const records = this.records(sessionId)
    const directory = this.directory(sessionId)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const file = openSync(join(directory, 'operations.jsonl'), 'a', 0o600)
    try { appendFileSync(file, JSON.stringify(record) + '\n'); fsyncSync(file) } finally { closeSync(file) }
    records.set(toolCallId, structuredClone(record))
  }
  artifact(sessionId: string, kind: 'snapshot' | 'screenshot', data: Buffer, extra: Partial<BrowserArtifact> = {}): BrowserArtifact {
    if (this.retired || this.deleted.has(sessionId)) throw new BrowserControlError('session_deleted')
    if (data.length > (kind === 'screenshot' ? 2 * 1024 * 1024 : 128 * 1024)) throw new BrowserControlError('artifact_too_large')
    if (kind === 'screenshot' && !(data[0] === 0xff && data[1] === 0xd8)) throw new BrowserControlError('invalid_screenshot')
    const directory = join(this.directory(sessionId), 'artifacts')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const id = randomUUID(), extension = kind === 'screenshot' ? 'jpg' : 'json'
    const file = join(directory, id + '.' + extension), temp = file + '.tmp'
    writeFileSync(temp, data, { mode: 0o600 }); renameSync(temp, file)
    this.prune(file)
    return { id, kind, mimeType: kind === 'screenshot' ? 'image/jpeg' : 'application/json', size: data.length, ...(extra.width ? { width: extra.width } : {}), ...(extra.height ? { height: extra.height } : {}) }
  }
  saveArtifacts(sessionId: string, tool: string, result: BrowserWireResult): BrowserArtifact[] {
    const artifacts: BrowserArtifact[] = []
    if (tool === 'browser_snapshot' && result.data) artifacts.push(this.artifact(sessionId, 'snapshot', Buffer.from(JSON.stringify(result.data))))
    if (result.image) {
      if (result.image.mimeType !== 'image/jpeg' || typeof result.image.data !== 'string' || result.image.data.length > 3 * 1024 * 1024 || !/^[A-Za-z0-9+/]*={0,2}$/.test(result.image.data)) throw new BrowserControlError('invalid_screenshot')
      artifacts.push(this.artifact(sessionId, 'screenshot', Buffer.from(result.image.data, 'base64'), result.image))
    }
    return artifacts
  }
  readArtifact(sessionId: string, artifactId: string): BrowserArtifactContent {
    if (this.retired || this.deleted.has(sessionId)) throw new BrowserControlError('artifact_expired')
    if (!BROWSER_ID.test(artifactId)) throw new BrowserControlError('invalid_artifact_id')
    const artifact = [...this.records(sessionId).values()].flatMap(record => record.operation.artifacts ?? []).find(item => item.id === artifactId)
    if (!artifact) throw new BrowserControlError('artifact_expired')
    const file = join(this.directory(sessionId), 'artifacts', artifactId + (artifact.kind === 'screenshot' ? '.jpg' : '.json'))
    if (!existsSync(file)) throw new BrowserControlError('artifact_expired')
    const data = readFileSync(file)
    if (data.length > 2 * 1024 * 1024) throw new BrowserControlError('artifact_too_large')
    return { ...artifact, data: data.toString('base64') }
  }
  remove(sessionId: string): void {
    this.directory(sessionId)
    this.deleted.add(sessionId)
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const tombstone = openSync(join(this.root, 'deleted.jsonl'), 'a', 0o600)
    try { appendFileSync(tombstone, sessionId + '\n'); fsyncSync(tombstone) } finally { closeSync(tombstone) }
    this.sessions.delete(sessionId)
    this.uploads.forget(sessionId)
    rmSync(this.directory(sessionId), { recursive: true, force: true })
  }
  retire(): void { this.retired = true; this.sessions.clear(); this.uploads.forget() }
  private prune(preserve: string): void {
    const root = join(this.root, 'sessions'), files: { file: string; size: number; at: number }[] = []
    for (const id of readdirSync(root)) {
      if (!BROWSER_ID.test(id)) continue
      const directory = join(root, id, 'artifacts')
      if (!existsSync(directory)) continue
      for (const name of readdirSync(directory)) {
        if (!/^[a-f0-9-]+\.(jpg|json)$/.test(name)) continue
        const file = join(directory, name), stat = statSync(file)
        files.push({ file, size: stat.size, at: stat.mtimeMs })
      }
    }
    let total = files.reduce((sum, file) => sum + file.size, 0)
    for (const item of files.sort((a, b) => a.at - b.at)) {
      if (total <= 256 * 1024 * 1024) break
      if (item.file === preserve) continue
      rmSync(item.file, { force: true }); total -= item.size
    }
  }
}
