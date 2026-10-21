/**
 * [INPUT]: 可信 ACP 连接、执行设备身份与聊天文件候选。
 * [OUTPUT]: 去重、限量批次和短期缓存的文件引用验证；失效的在途结果重新检查，断线不发起连接。
 * [POS]: 文件引用元数据协调器；不读取正文、不在控制端解析执行设备路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ClientContext } from '@agentclientprotocol/sdk'
import { deviceKey, parseDeviceFileRef, WORKSPACE_REFERENCE_BATCH_MAX, type RuntimeEndpoint, type WorkspaceReference, type WorkspaceResolveResult } from '@monkeyai/protocol'

interface Connection { agent: ClientContext; endpoint?: RuntimeEndpoint }
interface Pending { sessionId: string; path: string; refresh: boolean; stale?: boolean; resolve(value: WorkspaceReference): void; reject(error: Error): void; promise: Promise<WorkspaceReference> }
const FAILURE = new Set(['missing', 'outside', 'denied', 'invalid', 'unsupported', 'unavailable'])

export class ClientFileReferences {
  private connection: Connection | null = null
  private cache = new Map<string, { value: WorkspaceReference; until: number }>()
  private pending = new Map<string, Pending>()
  private queue = new Set<string>()
  private timer?: ReturnType<typeof setTimeout>
  private draining: Connection | null = null
  constructor(private readonly now = () => performance.now()) {}

  attach(agent: ClientContext, endpoint?: RuntimeEndpoint): void { this.detach(); this.connection = { agent, endpoint } }
  detach(): void {
    this.connection = null
    this.draining = null
    clearTimeout(this.timer)
    this.timer = undefined
    this.cache.clear()
    this.queue.clear()
    for (const item of this.pending.values()) item.reject(new Error('device_target_changed'))
    this.pending.clear()
  }
  invalidate(sessionId: string): void {
    for (const [key] of this.cache) if ((JSON.parse(key) as string[])[0] === sessionId) this.cache.delete(key)
    for (const [key, item] of this.pending) if (item.sessionId === sessionId && !this.queue.has(key)) item.stale = true
  }
  resolveCurrent(sessionId: string, path: string, refresh = false): Promise<WorkspaceReference> {
    if (!this.connection) return Promise.reject(new Error('runtime_unavailable'))
    return this.resolve(this.connection.agent, sessionId, path, refresh)
  }
  resolve(agent: ClientContext, sessionId: string, path: string, refresh = false): Promise<WorkspaceReference> {
    if (!this.connection || this.connection.agent !== agent) return Promise.reject(new Error('device_target_changed'))
    const key = JSON.stringify([sessionId, path])
    const pending = this.pending.get(key)
    if (pending) {
      if (refresh && !pending.refresh) { pending.refresh = true; if (!this.queue.has(key)) pending.stale = true }
      return pending.promise
    }
    const cached = this.cache.get(key)
    if (!refresh && cached && cached.until > this.now()) return Promise.resolve(cached.value)
    let resolve!: Pending['resolve'], reject!: Pending['reject']
    const promise = new Promise<WorkspaceReference>((yes, no) => { resolve = yes; reject = no })
    this.pending.set(key, { sessionId, path, refresh, resolve, reject, promise })
    this.queue.add(key)
    this.schedule()
    return promise
  }
  private schedule(): void {
    if (!this.timer && !this.draining) this.timer = setTimeout(() => { this.timer = undefined; void this.flush() }, 25)
  }
  private async flush(): Promise<void> {
    const connection = this.connection
    if (!connection || this.draining) return
    this.draining = connection
    try {
      while (this.connection === connection && this.queue.size) {
        const first = this.pending.get(this.queue.values().next().value!)!
        const keys = [...this.queue].filter(key => this.pending.get(key)?.sessionId === first.sessionId).slice(0, WORKSPACE_REFERENCE_BATCH_MAX)
        const entries = keys.map(key => this.pending.get(key)!)
        entries.forEach(item => { item.stale = false })
        keys.forEach(key => this.queue.delete(key))
        try {
          const result = await connection.agent.request<WorkspaceResolveResult>('_monkeyai/workspace/resolve', { sessionId: first.sessionId, paths: entries.map(item => item.path) })
          if (this.connection !== connection) return
          if (result.sessionId !== first.sessionId || !Array.isArray(result.items) || result.items.length !== entries.length) throw new Error('invalid_file_link')
          // Validate the complete batch before publishing any part of it.
          result.items.forEach((item, index) => this.check(item, entries[index]!, connection))
          result.items.forEach((value, index) => {
            const key = keys[index]!
            if (entries[index]!.stale) { this.queue.add(key); return }
            if (this.cache.size >= 512) this.cache.delete(this.cache.keys().next().value!)
            this.cache.set(key, { value, until: this.now() + (value.status === 'resolved' ? 15_000 : 2_000) })
            this.pending.delete(key)
            entries[index]!.resolve(value)
          })
        } catch (error) {
          if (this.connection !== connection) return
          keys.forEach((key, index) => {
            if (entries[index]!.stale) { this.queue.add(key); return }
            this.pending.delete(key)
            entries[index]!.reject(error instanceof Error ? error : new Error('file_read_failed'))
          })
        }
      }
    } finally {
      if (this.draining === connection) { this.draining = null; if (this.queue.size) this.schedule() }
    }
  }
  private check(value: WorkspaceReference, request: Pending, connection: Connection): void {
    if (!value || value.input !== request.path) throw new Error('invalid_file_link')
    if (value.status !== 'resolved') {
      if (!FAILURE.has(value.status)) throw new Error('invalid_file_link')
      return
    }
    if (!['file', 'directory'].includes(value.kind) || typeof value.path !== 'string' || !value.path || /[\\\u0000-\u001f\u007f]/.test(value.path) || /^[a-z]:/i.test(value.path)) throw new Error('invalid_file_link')
    const root = value.kind === 'directory' && value.path === '.'
    if (!root && value.path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('invalid_file_link')
    const target = connection.endpoint?.target
    if (target?.transport === 'relay' && value.kind === 'file') {
      const ref = parseDeviceFileRef(value.fileRef)
      if (deviceKey(ref) !== deviceKey(target) || ref.sessionId !== request.sessionId || ref.path !== value.path) throw new Error('device_target_changed')
    } else if (value.fileRef) throw new Error('invalid_file_link')
  }
}

export const clientFileReferences = new ClientFileReferences()
