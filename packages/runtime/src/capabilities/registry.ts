import type { AgentContext } from '@agentclientprotocol/sdk'
import type { CapabilitiesSnapshot, CapabilityManifest, CapabilityMcpServer, CapabilityStatus } from '@monkeyai/protocol'

// 在线能力的登记（docs/RUNTIME-ARCHITECTURE.md 4.2）。能力挂在注册它的连接上：同 id 再注册即更新，连接断开即注销。
// 任何变化都让 revision 加一；会话资源以它判断要不要热更新。

export interface RegisteredCapability {
  manifest: CapabilityManifest
  /** 注册它的连接（连接级上下文），生命周期请求发给它 */
  owner: AgentContext
  ownerKey: unknown
}

export class CapabilityConflictError extends Error {
  readonly reason = 'capability_server_conflict'
  constructor(server: string) {
    super(`capability server ${server} is registered by another capability`)
  }
}

export class CapabilityRegistry {
  private readonly entries = new Map<string, RegisteredCapability>()
  private readonly listeners = new Set<() => void>()
  revision = 0

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  register(manifest: CapabilityManifest, owner: AgentContext, ownerKey: unknown): void {
    // 服务名在所有能力之间唯一：引擎配置和 /cap/<name> 都按名字找服务
    for (const [id, entry] of this.entries) {
      if (id === manifest.id) continue
      const taken = manifest.provides.mcp?.find(server => entry.manifest.provides.mcp?.some(other => other.name === server.name))
      if (taken) throw new CapabilityConflictError(taken.name)
    }
    const previous = this.entries.get(manifest.id)
    this.entries.set(manifest.id, { manifest, owner, ownerKey })
    if (previous && previous.ownerKey === ownerKey && JSON.stringify(previous.manifest) === JSON.stringify(manifest)) return
    this.changed()
  }

  owns(id: string, ownerKey: unknown): boolean {
    return this.entries.get(id)?.ownerKey === ownerKey
  }

  /** 只有注册它的连接能注销 */
  unregister(id: string, ownerKey: unknown): boolean {
    const entry = this.entries.get(id)
    if (!entry || entry.ownerKey !== ownerKey) return false
    this.entries.delete(id)
    this.changed()
    return true
  }

  /** 连接断开：它注册的能力全部下线 */
  dropOwner(ownerKey: unknown): void {
    let dropped = false
    for (const [id, entry] of this.entries) if (entry.ownerKey === ownerKey) { this.entries.delete(id); dropped = true }
    if (dropped) this.changed()
  }

  get(id: string): RegisteredCapability | undefined {
    return this.entries.get(id)
  }

  list(): RegisteredCapability[] {
    return [...this.entries.values()]
  }

  /** 按服务名找服务及其能力 */
  server(name: string): { capability: RegisteredCapability; server: CapabilityMcpServer } | undefined {
    for (const capability of this.entries.values()) {
      const server = capability.manifest.provides.mcp?.find(item => item.name === name)
      if (server) return { capability, server }
    }
  }

  status(id: string): CapabilityStatus | undefined {
    const entry = this.entries.get(id)
    if (!entry) return undefined
    const { manifest } = entry
    const missing = (manifest.requires?.capabilities ?? []).filter(required => !this.entries.has(required))
    return { id, version: manifest.version, servers: (manifest.provides.mcp ?? []).map(server => server.name), state: missing.length ? 'degraded' : 'ready', ...(missing.length ? { missing } : {}) }
  }

  snapshot(): CapabilitiesSnapshot {
    return { revision: this.revision, capabilities: [...this.entries.keys()].map(id => this.status(id)!) }
  }

  private changed(): void {
    this.revision++
    for (const listener of this.listeners) listener()
  }
}
