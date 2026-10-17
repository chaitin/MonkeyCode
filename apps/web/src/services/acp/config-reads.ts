/**
 * [INPUT]: 依赖配置读取协商、可信端点与共用数据读取器。
 * [OUTPUT]: 按最低修订读取配置，并读取已协商的资源正文；本机沿用 ACP。
 * [POS]: 配置数据通道协调器；断线取消读取，旧连接不能消费新配置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ClientContext } from '@agentclientprotocol/sdk'
import { ErrorCode, isConfigResourceRead, type RuntimeEndpoint } from '@monkeyai/protocol'
import { readRuntimeResult, RUNTIME_READ_MAX_BYTES } from '@/services/host/runtime-read'

interface Connection { agent: ClientContext; endpoint: RuntimeEndpoint; limit: number; resources: boolean; abort: AbortController }
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
export class ClientConfigReads {
  private connection: Connection | null = null
  private remote = false
  attach(agent: ClientContext, endpoint: RuntimeEndpoint | undefined, support: unknown): void {
    this.detach()
    this.remote = endpoint?.target?.transport === 'relay'
    if (!this.remote || !endpoint || !object(support) || support.version !== 1 || !Number.isSafeInteger(support.maxBytes) || Number(support.maxBytes) <= 0 || Number(support.maxBytes) > RUNTIME_READ_MAX_BYTES) return
    this.connection = { agent, endpoint, limit: Number(support.maxBytes), resources: support.resources === 1, abort: new AbortController() }
  }
  detach(): void { this.connection?.abort.abort(); this.connection = null }
  async read<T>(agent: ClientContext, minimumRevision = 0): Promise<T> {
    if (!this.remote) return agent.request<T>('_monkeyai/config/get', {})
    const connection = this.connection
    const result = await this.request<unknown>(agent, '_monkeyai/config/get', {})
    if (this.connection !== connection) throw new Error(ErrorCode.deviceTargetChanged)
    if (!object(result) || !Number.isSafeInteger(result.viewRevision) || Number(result.viewRevision) < minimumRevision) throw new Error(ErrorCode.configReadFailed)
    return result as T
  }
  async request<T>(agent: ClientContext, method: string, params: unknown): Promise<T> {
    if (method !== '_monkeyai/config/get' && !isConfigResourceRead(method)) throw new Error(ErrorCode.configReadsUnavailable)
    if (!this.remote) return agent.request<T>(method, params)
    const connection = this.connection
    if (!connection) throw new Error(ErrorCode.configReadsUnavailable)
    if (isConfigResourceRead(method) && !connection.resources) throw new Error(ErrorCode.configReadsUnavailable)
    const check = () => { if (this.connection !== connection || connection.agent !== agent) throw new Error(ErrorCode.deviceTargetChanged) }
    const result = await readRuntimeResult(connection.endpoint, 'read/config', { method, params }, { signal: connection.abort.signal, maxBytes: connection.limit, check, failed: ErrorCode.configReadFailed, tooLarge: ErrorCode.configReadTooLarge })
    check()
    return result as T
  }
}
export const clientConfigReads = new ClientConfigReads()
