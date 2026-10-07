import type { AgentContext } from '@agentclientprotocol/sdk'

// 在线客户端连接的登记，以及"哪些连接打开了哪个会话"。
// SDK 给每个请求一个新的上下文对象，同一条连接的身份取自它内部的 connectionContext；
// 连接关闭时这里清掉所有指向它的引用，再通知运行时处理审批改投等后续动作。

interface SessionLinks {
  /** 最近在本会话上活跃的连接（连接级上下文）；断开后为空 */
  last: AgentContext | null
  /** 打开过本会话且仍在线的连接标识 */
  watchers: Set<unknown>
}

export class ClientRegistry {
  /** 在线连接：连接标识 → 连接级上下文 */
  private readonly clients = new Map<unknown, AgentContext>()
  private readonly sessions = new Map<string, SessionLinks>()
  private readonly snapshotClients = new Set<unknown>()
  /** 能力进程的连接：注册能力、收生命周期请求，不是给人看的界面，审批与提问不投给它 */
  private readonly capabilityClients = new Set<unknown>()

  private readonly onClosed: (key: unknown) => void

  constructor(onClosed: (key: unknown) => void = () => {}) {
    this.onClosed = onClosed
  }

  /** 同一条连接上的每个请求上下文都是新对象；用 SDK 暴露的连接上下文做连接身份 */
  keyOf(cx: AgentContext): unknown {
    return (cx as unknown as { connectionContext?: unknown }).connectionContext ?? cx
  }

  /** 新连接：登记连接级上下文，连接关闭时清理所有引用并通知 */
  add(cx: AgentContext, closed: Promise<unknown>): void {
    const key = this.keyOf(cx)
    this.clients.set(key, cx)
    void closed.then(() => this.remove(key))
  }

  private remove(key: unknown): void {
    this.clients.delete(key)
    this.snapshotClients.delete(key)
    this.capabilityClients.delete(key)
    for (const links of this.sessions.values()) {
      links.watchers.delete(key)
      if (links.last && this.keyOf(links.last) === key) links.last = null
    }
    this.onClosed(key)
  }

  setMessageSnapshots(cx: AgentContext, enabled: boolean): void {
    const key = this.keyOf(cx)
    if (enabled) this.snapshotClients.add(key)
    else this.snapshotClients.delete(key)
  }

  messageSnapshots(cx: AgentContext): boolean {
    return this.snapshotClients.has(this.keyOf(cx))
  }

  /** initialize 时声明 _meta.role = 'capability' 的连接 */
  /** 这个连接在 initialize 里声明自己是能力进程 */
  isCapabilityClient(cx: AgentContext): boolean {
    return this.capabilityClients.has(this.keyOf(cx))
  }

  setCapabilityClient(cx: AgentContext, enabled: boolean): void {
    const key = this.keyOf(cx)
    if (enabled) this.capabilityClients.add(key)
    else this.capabilityClients.delete(key)
  }

  /** 请求级上下文换成连接级上下文，后者在连接关闭前一直可用 */
  link(cx: AgentContext): AgentContext {
    return this.clients.get(this.keyOf(cx)) ?? cx
  }

  alive(cx: AgentContext | null | undefined): cx is AgentContext {
    return Boolean(cx) && this.clients.has(this.keyOf(cx!))
  }

  /** 最近连上的界面客户端；没有时为空。能力进程的连接不算 */
  latest(): AgentContext | null {
    return [...this.clients.entries()].filter(([key]) => !this.capabilityClients.has(key)).at(-1)?.[1] ?? null
  }

  /** 给所有在线连接发一条通知 */
  broadcast(method: string, params: unknown): void {
    for (const cx of this.clients.values()) void cx.notify(method, params).catch(() => {})
  }

  /** 记录连接打开了会话并成为它最近活跃的连接；返回连接级上下文 */
  watch(sessionId: string, cx: AgentContext): AgentContext {
    const link = this.link(cx)
    const links = this.links(sessionId)
    links.last = link
    links.watchers.add(this.keyOf(link))
    return link
  }

  /** 打开过会话且仍在线的连接 */
  targets(sessionId: string): AgentContext[] {
    const links = this.sessions.get(sessionId)
    if (!links) return []
    const out: AgentContext[] = []
    for (const key of links.watchers) {
      const cx = this.clients.get(key)
      if (cx) out.push(cx)
      else links.watchers.delete(key)
    }
    return out
  }

  /** 投递目标：本会话最近活跃的连接，其次打开过本会话的，最后任意在线客户端 */
  pick(sessionId: string): AgentContext | null {
    const last = this.sessions.get(sessionId)?.last
    if (this.alive(last)) return last
    return this.targets(sessionId).at(-1) ?? this.latest()
  }

  /** 会话关闭：不再跟踪谁打开过它 */
  forget(sessionId: string): void {
    this.sessions.delete(sessionId)
  }

  private links(sessionId: string): SessionLinks {
    let links = this.sessions.get(sessionId)
    if (!links) {
      links = { last: null, watchers: new Set() }
      this.sessions.set(sessionId, links)
    }
    return links
  }
}
