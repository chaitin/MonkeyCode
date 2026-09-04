import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// 会话投影存储（第一版：每会话一个 JSON 文件，内存为主、落盘节流）。
// 运行时是会话的唯一权威：UI 打开历史会话时从这里按消息分页读，不看引擎的原始日志。
// 后续换 SQLite 时只改这个文件。

export type SessionStatus = 'created' | 'running' | 'idle' | 'interrupted' | 'error'
export type ToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

export interface StoredToolCall {
  id: string
  name: string
  title: string
  kind: string
  status: ToolStatus
  input?: unknown
  /** 引擎推送的截断预览（≤500 字符）；全文以后经资源接口回读 */
  output?: string
  isError?: boolean
  startedAt: number
  endedAt?: number
}

export interface StoredMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  at: number
  /** 本条 assistant 消息期间发生的工具调用 id，按发生顺序 */
  toolCalls: string[]
}

export interface StoredSession {
  id: string
  cwd: string
  title?: string
  model?: string
  mode: string
  status: SessionStatus
  createdAt: string
  updatedAt: string
  messages: StoredMessage[]
  toolCalls: Record<string, StoredToolCall>
  context?: { used: number; window: number }
  lastError?: string
}

export interface SessionSummary {
  id: string
  cwd: string
  title?: string
  status: SessionStatus
  updatedAt: string
}

export class SessionStore {
  private dir: string
  private cache = new Map<string, StoredSession>()
  private timers = new Map<string, NodeJS.Timeout>()

  constructor(profileDir: string) {
    this.dir = join(profileDir, 'runtime', 'sessions')
    mkdirSync(this.dir, { recursive: true })
  }

  private file(id: string): string {
    return join(this.dir, `${id}.json`)
  }

  create(session: StoredSession): StoredSession {
    this.cache.set(session.id, session)
    this.flush(session.id)
    return session
  }

  get(id: string): StoredSession | null {
    const cached = this.cache.get(id)
    if (cached) return cached
    try {
      const s = JSON.parse(readFileSync(this.file(id), 'utf8')) as StoredSession
      this.cache.set(id, s)
      return s
    } catch {
      return null
    }
  }

  /** 标记脏并节流落盘 */
  touch(session: StoredSession): void {
    session.updatedAt = new Date().toISOString()
    if (this.timers.has(session.id)) return
    this.timers.set(
      session.id,
      setTimeout(() => {
        this.timers.delete(session.id)
        this.flush(session.id)
      }, 300),
    )
  }

  flush(id: string): void {
    const s = this.cache.get(id)
    if (!s) return
    const target = this.file(id)
    const tmp = `${target}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 })
    renameSync(tmp, target)
  }

  flushAll(): void {
    for (const id of this.cache.keys()) this.flush(id)
  }

  list(): SessionSummary[] {
    const out: SessionSummary[] = []
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith('.json')) continue
      const s = this.get(name.slice(0, -5))
      if (s) out.push({ id: s.id, cwd: s.cwd, title: s.title, status: s.status, updatedAt: s.updatedAt })
    }
    return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
  }

  delete(id: string): void {
    this.cache.delete(id)
    const t = this.timers.get(id)
    if (t) clearTimeout(t)
    this.timers.delete(id)
    if (existsSync(this.file(id))) rmSync(this.file(id))
  }
}
