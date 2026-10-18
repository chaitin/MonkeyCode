/**
 * [INPUT]: 依赖写入协商、可信端点与有界 HTTP 结果读取。
 * [OUTPUT]: 经数据通道提交文本资源，仅校验小回执，不自动重发变更。
 * [POS]: 操作协调器的资源传输层；持久记录必须在调用此入口前完成。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ClientContext } from '@agentclientprotocol/sdk'
import { checkedResourceWriteReceipt, ErrorCode, isResourceWriteRequest, RESOURCE_WRITE_MAX_BYTES, type RuntimeEndpoint, type ResourceWriteReceipt } from '@monkeyai/protocol'
import { readRuntimeResult } from '@/services/host/runtime-read'

interface Connection { agent: ClientContext; endpoint: RuntimeEndpoint; limit: number; kinds: string[]; abort: AbortController }
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
export class ClientResourceWrites {
  private connection: Connection | null = null
  attach(agent: ClientContext, endpoint: RuntimeEndpoint | undefined, support: unknown): void {
    this.detach()
    if (endpoint?.target?.transport !== 'relay' || !object(support) || support.version !== 1 || !Number.isSafeInteger(support.maxBytes) || Number(support.maxBytes) <= 0 || Number(support.maxBytes) > RESOURCE_WRITE_MAX_BYTES || !Array.isArray(support.kinds) || !support.kinds.every(kind => ['rule', 'skill', 'expert'].includes(String(kind)))) return
    this.connection = { agent, endpoint, limit: Number(support.maxBytes), kinds: support.kinds as string[], abort: new AbortController() }
  }
  detach(): void { this.connection?.abort.abort(); this.connection = null }
  async submit(agent: ClientContext, method: string, params: Record<string, unknown>): Promise<ResourceWriteReceipt> {
    const current = this.connection, kind = method === '_monkeyai/resources/skills/create' ? 'skill' : String(params.kind)
    if (!current || !isResourceWriteRequest(method, params) || !current.kinds.includes(kind)) throw new Error(ErrorCode.resourceWritesUnavailable)
    const check = () => { if (this.connection !== current || current.agent !== agent) throw new Error(ErrorCode.deviceTargetChanged) }
    check()
    const body = { method, params }
    if (new TextEncoder().encode(JSON.stringify(body)).byteLength > current.limit) throw new Error(ErrorCode.resourceWriteTooLarge)
    const result = await readRuntimeResult(current.endpoint, 'write/resource', body, { signal: current.abort.signal, maxBytes: 64 * 1024, timeoutMs: 180_000, check, failed: ErrorCode.outcomeUnknown, tooLarge: ErrorCode.invalidOperationResponse })
    check()
    return checkedResourceWriteReceipt(method, params, result)
  }
}
export const clientResourceWrites = new ClientResourceWrites()
