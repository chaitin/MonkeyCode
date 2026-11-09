/**
 * [INPUT]: 依赖 TerminalClient 的独立槽位、目标身份和活动终端列表。
 * [OUTPUT]: 提供同一会话的标签顺序、选中项、新建、关闭及页面恢复。
 * [POS]: 终端标签的业务状态；进程与显示缓存仍归 TerminalSession。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { deviceKey, ErrorCode } from '@monkeyai/protocol'
import type { TerminalClient, TerminalScope, TerminalSession } from './client.ts'

interface Tabs { slots: number[]; active: number | null; creating: boolean }
export class TerminalWorkspace {
  private state: Tabs = { slots: [0], active: 0, creating: false }
  private key = ''
  private opening: Promise<void> | null = null
  private readonly listeners = new Set<() => void>()
  private readonly client: TerminalClient
  readonly scope: TerminalScope
  constructor(client: TerminalClient, scope: TerminalScope) { this.client = client; this.scope = scope; this.rebind() }
  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  readonly snapshot = (): Tabs => this.state
  entry(slot: number): TerminalSession { return this.client.session({ ...this.scope, slot }) }
  private update(change: Partial<Tabs>): void {
    this.state = { ...this.state, ...change }
    try { sessionStorage.setItem(this.key, JSON.stringify({ slots: this.state.slots, active: this.state.active })) } catch { /* 页面存储不可用时保留内存状态。 */ }
    for (const listener of this.listeners) listener()
  }
  rebind(): void {
    const endpoint = this.client.binding?.endpoint
    if (!endpoint) return
    const key = 'monkeyai.terminal-tabs.' + JSON.stringify([endpoint.target ? deviceKey(endpoint.target) : 'local', this.scope.accountId, this.scope.sessionId])
    if (this.key === key) return
    this.key = key
    let slots = [0], active: number | null = 0
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null')
      if (saved && typeof saved === 'object' && 'slots' in saved && Array.isArray(saved.slots) && saved.slots.length <= 8 && saved.slots.every(value => Number.isInteger(value) && value >= 0 && value < 8) && new Set(saved.slots).size === saved.slots.length) {
        slots = saved.slots as number[]
        active = 'active' in saved && typeof saved.active === 'number' && slots.includes(saved.active) ? saved.active : slots[0] ?? null
      }
    } catch { /* 损坏的标签记录不作为进程创建指令。 */ }
    this.update({ slots, active, creating: false })
  }
  select(slot: number): void { if (this.state.slots.includes(slot)) this.update({ active: slot }) }
  async refresh(): Promise<void> {
    const binding = this.client.binding, key = this.key
    const list = await this.client.list()
    if (this.client.binding !== binding || this.key !== key) return
    const slots = [...this.state.slots]
    for (const item of list.items) if (item.sessionId === this.scope.sessionId && !slots.includes(item.slot ?? 0)) slots.push(item.slot ?? 0)
    if (slots.length !== this.state.slots.length) this.update({ slots, active: this.state.active ?? slots[0] ?? null })
    await Promise.all(slots.filter(slot => !this.entry(slot).snapshot().stale).map(slot => this.entry(slot).refresh()))
  }
  firstOpen(): Promise<void> {
    if (this.opening) return this.opening
    const task = this.openInitial()
    this.opening = task
    void task.finally(() => { if (this.opening === task) this.opening = null }).catch(() => {})
    return task
  }
  private async openInitial(): Promise<void> {
    await this.refresh()
    if (this.state.active === null) { await this.create(); return }
    const entry = this.entry(this.state.active)
    await entry.firstOpen().catch(error => entry.report(error))
  }
  async create(): Promise<void> {
    if (this.state.creating) return
    const max = this.client.snapshot()?.multiplePerSession ? 8 : 1
    this.update({ creating: true })
    try {
      await this.refresh()
      const slot = Array.from({ length: max }, (_, index) => index).find(index => !this.state.slots.includes(index))
      if (slot === undefined) throw new Error(ErrorCode.terminalLimitReached)
      const entry = this.entry(slot)
      this.update({ slots: [...this.state.slots, slot], active: slot })
      await entry.create().catch(error => entry.report(error))
    } finally { this.update({ creating: false }) }
  }
  async close(slot: number, terminalId = this.entry(slot).snapshot().info?.terminalId): Promise<void> {
    const entry = this.entry(slot), key = this.key, binding = this.client.binding
    if (this.opening) await this.opening.catch(() => {})
    await entry.settleCreation()
    if (this.client.binding !== binding || this.key !== key) return
    let info = entry.snapshot().stale ? entry.snapshot().info : await entry.refresh()
    if (!entry.snapshot().stale && terminalId && info?.terminalId !== terminalId) throw new Error(ErrorCode.terminalConflict)
    if (!entry.snapshot().stale && info && ['starting', 'running', 'closing'].includes(info.state)) {
      await entry.end()
      const until = Date.now() + 10_000
      do {
        info = await entry.refresh()
        if (info.terminalId !== terminalId && terminalId) throw new Error(ErrorCode.terminalConflict)
        if (info.state !== 'closing' && info.state !== 'starting' && info.state !== 'running') break
        if (info.lastError || Date.now() >= until) throw new Error(info.lastError || ErrorCode.terminalCleanupFailed)
        await new Promise(resolve => setTimeout(resolve, 100))
      } while (this.client.binding === binding)
    }
    if (this.client.binding !== binding || this.key !== key) return
    const index = this.state.slots.indexOf(slot), slots = this.state.slots.filter(value => value !== slot)
    this.update({ slots, active: this.state.active === slot ? slots[Math.min(index, slots.length - 1)] ?? null : this.state.active })
  }
}
