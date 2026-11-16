/**
 * [INPUT]: 依赖可信设备目标、runtime 票据请求和单调计时。
 * [OUTPUT]: 按设备串行申请和续期；按指定票据重新核验端点，旧请求不覆盖新票据，关窗暂停续期。
 * [POS]: Desktop main 的远程凭据供给器；沿用 runtime 确认的 HTTP/HTTPS 协议，拒绝账号切换后的迟到结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { deviceKey, parseDeviceTarget, ErrorCode, type DeviceTarget, type DeviceTicket, type RuntimeEndpoint } from '@monkeyai/protocol'

interface Entry {
  target: DeviceTarget
  ticket?: DeviceTicket
  expires: number
  active: boolean
  pending?: Promise<RuntimeEndpoint>
  timer?: ReturnType<typeof setTimeout>
}

export class DeviceConnections {
  private entries = new Map<string, Entry>()
  private readonly request: (target: DeviceTarget, connectionId?: string) => Promise<DeviceTicket>
  private readonly now: () => number
  constructor(request: (target: DeviceTarget, connectionId?: string) => Promise<DeviceTicket>, now: () => number = () => performance.now()) { this.request = request; this.now = now }

  get(target: DeviceTarget, rejectedToken?: string): Promise<RuntimeEndpoint> {
    if (target.transport !== 'relay') return Promise.reject(new Error(ErrorCode.invalidDeviceTarget))
    const key = deviceKey(target)
    let entry = this.entries.get(key)
    if (!entry) {
      entry = { target: parseDeviceTarget(target), expires: 0, active: false }
      this.entries.set(key, entry)
    }
    const active = entry.active
    entry.active = true
    if (entry.pending) return entry.pending
    if (active && entry.ticket && this.now() < entry.expires && entry.ticket.token !== rejectedToken) return Promise.resolve(this.endpoint(entry))
    return this.renew(key, entry)
  }

  /** 同账号重开复用逻辑连接并重新换票；闲置期间不续期，不延长原截止点。 */
  release(target: DeviceTarget): void {
    const key = deviceKey(target), entry = this.entries.get(key)
    if (!entry) return
    entry.active = false
    this.expireIdle(key, entry)
  }
  clear(): void {
    for (const entry of this.entries.values()) if (entry.timer) clearTimeout(entry.timer)
    this.entries.clear()
  }
  private endpoint(entry: Entry): RuntimeEndpoint {
    return { scopes: [...entry.ticket!.scopes], httpBase: entry.ticket!.httpBase, token: entry.ticket!.token, target: { ...entry.target }, connectionId: entry.ticket!.connectionId, ...(entry.ticket!.filesOrigin ? { filesOrigin: entry.ticket!.filesOrigin } : {}) }
  }
  private renew(key: string, entry: Entry): Promise<RuntimeEndpoint> {
    if (entry.pending) return entry.pending
    const started = this.now()
    const previous = started < entry.expires ? entry.ticket : undefined
    const task = this.request(entry.target, previous?.connectionId).then(ticket => {
      if (this.entries.get(key) !== entry) throw new Error(ErrorCode.deviceTargetChanged)
      const base = new URL(ticket.httpBase)
      if (ticket.filesOrigin !== undefined) {
        const files = new URL(ticket.filesOrigin)
        if (files.protocol !== base.protocol || files.username || files.password || files.search || files.hash || !['', '/'].includes(files.pathname)) throw new Error(ErrorCode.invalidDeviceTicket)
      }
      if (ticket.machineId !== entry.target.machineId || !Number.isSafeInteger(ticket.version) || ticket.version < 1 || (previous && (ticket.connectionId !== previous.connectionId || ticket.version <= previous.version)) || !/^[0-9a-f-]{36}$/.test(ticket.connectionId) || !/^[A-Za-z0-9_-]{32,256}$/.test(ticket.token) || !Number.isSafeInteger(ticket.remainingMs) || ticket.remainingMs <= 0 || ticket.remainingMs > 900_000 || !['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || !base.pathname.endsWith(`/api/v1/endpoints/${entry.target.machineId}/proxy/`)) throw new Error(ErrorCode.invalidDeviceTicket)
      const expires = started + ticket.remainingMs
      if (this.now() >= expires) throw new Error(ErrorCode.invalidDeviceTicket)
      entry.ticket = { ...ticket, scopes: [...ticket.scopes] }
      entry.expires = expires
      if (entry.active) this.schedule(key, entry, Math.max(1, expires - this.now() - Math.min(60_000, ticket.remainingMs / 5)))
      return this.endpoint(entry)
    }).catch(error => {
      if (this.entries.get(key) === entry) {
        // 已撤销或不再有效的逻辑连接不能复用；后续连接重试仍须通过服务端授权。
        if ((error as { data?: { reason?: unknown } } | null)?.data?.reason === 'connection_expired') {
          if (entry.timer) clearTimeout(entry.timer)
          this.entries.delete(key)
          throw error
        }
        // 旧票据仅使用到原截止点；失败不会延长有效期，也不自动重放业务请求。
        if (this.now() >= entry.expires) entry.ticket = undefined
        else if (entry.active) this.schedule(key, entry, Math.min(5_000, entry.expires - this.now()))
      }
      throw error
    }).finally(() => {
      if (entry.pending === task) entry.pending = undefined
      if (this.entries.get(key) === entry && !entry.active) this.expireIdle(key, entry)
    })
    entry.pending = task
    return task
  }
  private schedule(key: string, entry: Entry, delay: number): void {
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = setTimeout(() => {
      entry.timer = undefined
      if (this.entries.get(key) === entry && entry.active) void this.renew(key, entry).catch(() => {})
    }, delay)
    entry.timer.unref?.()
  }
  private expireIdle(key: string, entry: Entry): void {
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = undefined
    // 在途申请仍可能占用服务端额度，等回包后保留原连接；不能丢弃后立即补建。
    if (entry.pending) return
    if (!entry.ticket || this.now() >= entry.expires) { this.entries.delete(key); return }
    entry.timer = setTimeout(() => {
      entry.timer = undefined
      if (this.entries.get(key) === entry && !entry.active) this.expireIdle(key, entry)
    }, Math.max(1, entry.expires - this.now()))
    entry.timer.unref?.()
  }
}
