import type { AgentContext, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import type { EngineAnswer } from '../engines/types.ts'

// 引擎发来的审批与提问的待处理队列。
// 没有在线客户端时留在队列，连接打开本会话时再投递；连接断开不算用户拒绝，请求改投其它客户端或等待重连。
// 引擎取消的请求作废；会话关闭时以拒绝收尾，引擎那边不会永久挂起。

export interface PendingInteraction {
  kind: 'permission' | 'question'
  requestId: string
  /** 发给客户端的 ACP 方法与参数 */
  method: string
  params: unknown
  /** 正在投递的连接；空表示等待客户端 */
  target: AgentContext | null
}

export interface ApprovalQueueDeps {
  /** 选择投递目标；没有在线客户端时为空 */
  pick(sessionId: string): AgentContext | null
  alive(cx: AgentContext): boolean
  /** 会话是否仍存在；已删除的会话不再答复引擎 */
  exists(sessionId: string): boolean
  /** 答复引擎前把会话日志刷盘 */
  flush(sessionId: string): void
  respondPermission(requestId: string, approved: boolean, remember?: boolean): Promise<void>
  respondQuestion(requestId: string, answers: EngineAnswer[], cancelled?: boolean): Promise<void>
  log(line: string): void
}

export class ApprovalQueue {
  /** 会话 → 请求 → 待处理项 */
  private readonly pending = new Map<string, Map<string, PendingInteraction>>()

  private readonly deps: ApprovalQueueDeps

  constructor(deps: ApprovalQueueDeps) {
    this.deps = deps
  }

  /** 登记一条新的审批或提问并尝试投递 */
  enqueue(sessionId: string, entry: Omit<PendingInteraction, 'target'>): void {
    this.entries(sessionId).set(entry.requestId, { ...entry, target: null })
    this.deliver(sessionId)
  }

  /** 把没有投递目标的请求交给在线客户端；没有就留在队列 */
  deliver(sessionId: string): void {
    const entries = this.pending.get(sessionId)
    if (!entries) return
    for (const entry of entries.values()) {
      if (entry.target) continue
      const cx = this.deps.pick(sessionId)
      if (!cx) {
        this.deps.log(`session ${sessionId}: ${entry.kind} ${entry.requestId} is waiting for a client`)
        return
      }
      entry.target = cx
      void this.dispatch(sessionId, entry, cx)
    }
  }

  /** 引擎已取消（轮次取消或超时）：不再投递也不答复；返回被撤回的项，供通知客户端 */
  cancel(sessionId: string, requestId: string): PendingInteraction | undefined {
    const entries = this.pending.get(sessionId)
    const entry = entries?.get(requestId)
    entries?.delete(requestId)
    return entry
  }

  /** 切到免审批：等待中的审批全部放行（不记住），提问照旧等用户；返回放行的项，供通知客户端收掉卡片 */
  async approvePermissions(sessionId: string): Promise<PendingInteraction[]> {
    const entries = this.pending.get(sessionId)
    if (!entries) return []
    const approved = [...entries.values()].filter((entry) => entry.kind === 'permission')
    if (!approved.length) return []
    for (const entry of approved) entries.delete(entry.requestId)
    this.deps.flush(sessionId)
    await Promise.all(approved.map((entry) => this.deps.respondPermission(entry.requestId, true).catch((error: Error) => this.deps.log(`could not approve permission ${entry.requestId}: ${error.message}`))))
    return approved
  }

  /** 引擎退出：请求全部作废 */
  clear(sessionId: string): void {
    this.pending.delete(sessionId)
  }

  /** 会话关闭：以拒绝收尾，引擎那边不会永久挂起 */
  async drain(sessionId: string): Promise<void> {
    const entries = this.pending.get(sessionId)
    this.pending.delete(sessionId)
    if (!entries) return
    await Promise.allSettled([...entries.values()].map((entry) => this.decline(entry)))
  }

  /** 连接关闭：它手里的请求改投其它客户端或等待重连 */
  retarget(): void {
    for (const [sessionId, entries] of this.pending) {
      let changed = false
      for (const entry of entries.values()) {
        if (entry.target && !this.deps.alive(entry.target)) {
          entry.target = null
          changed = true
        }
      }
      if (changed) this.deliver(sessionId)
    }
  }

  private entries(sessionId: string): Map<string, PendingInteraction> {
    let entries = this.pending.get(sessionId)
    if (!entries) {
      entries = new Map()
      this.pending.set(sessionId, entries)
    }
    return entries
  }

  private current(sessionId: string, entry: PendingInteraction, cx: AgentContext): boolean {
    return this.pending.get(sessionId)?.get(entry.requestId) === entry && entry.target === cx
  }

  private async dispatch(sessionId: string, entry: PendingInteraction, cx: AgentContext): Promise<void> {
    let result: unknown
    try {
      result = await cx.request(entry.method, entry.params)
    } catch {
      if (!this.current(sessionId, entry, cx)) return
      if (!this.deps.alive(cx)) {
        // 连接断开不是用户拒绝：保留请求，交给其它客户端或等待重连
        entry.target = null
        this.deliver(sessionId)
        return
      }
      this.pending.get(sessionId)?.delete(entry.requestId)
      if (this.deps.exists(sessionId)) await this.decline(entry)
      return
    }
    // 引擎已取消、会话已关闭或请求已改投他处：这个回答作废
    if (!this.current(sessionId, entry, cx)) return
    this.pending.get(sessionId)?.delete(entry.requestId)
    if (!this.deps.exists(sessionId)) return
    this.deps.flush(sessionId)
    await this.answer(entry, result)
  }

  private async answer(entry: PendingInteraction, result: unknown): Promise<void> {
    try {
      if (entry.kind === 'permission') {
        const outcome = (result as RequestPermissionResponse).outcome
        if (outcome.outcome === 'cancelled') {
          await this.deps.respondPermission(entry.requestId, false)
          return
        }
        const approved = outcome.optionId === 'allow' || outcome.optionId === 'allow_always'
        await this.deps.respondPermission(entry.requestId, approved, outcome.optionId === 'allow_always')
      } else {
        const r = result as { answers?: EngineAnswer[]; cancelled?: boolean }
        if (r.cancelled || !r.answers?.length) await this.deps.respondQuestion(entry.requestId, [], true)
        else await this.deps.respondQuestion(entry.requestId, r.answers)
      }
    } catch (error) {
      this.deps.log(`could not answer ${entry.kind} ${entry.requestId}: ${(error as Error).message}`)
    }
  }

  private async decline(entry: PendingInteraction): Promise<void> {
    const done = entry.kind === 'permission' ? this.deps.respondPermission(entry.requestId, false) : this.deps.respondQuestion(entry.requestId, [], true)
    await done.catch(() => {})
  }
}
