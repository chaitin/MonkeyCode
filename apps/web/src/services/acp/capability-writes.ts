/**
 * [INPUT]: 依赖执行端 MCP 命令协商、固定设备身份与有界 JSON 读取。
 * [OUTPUT]: 提交已持久保存的能力命令，返回持久受理记录；公开当前写入能力和最后协商布局快照。
 * [POS]: 设计写入传输适配；不自动重发，不在远程降级为本机调用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ClientContext } from '@agentclientprotocol/sdk'
import { CAPABILITY_INVOKE_METHOD, CAPABILITY_WRITE_MAX_BYTES, ErrorCode, type RuntimeEndpoint } from '@monkeyai/protocol'
import { readRuntimeJSON } from '@/services/host/runtime-read'
interface Connection { agent: ClientContext; endpoint: RuntimeEndpoint; limit: number; abort: AbortController }
class ClientCapabilityWrites {
  private connection: Connection | null = null
  private lastSupported = false
  supported = (): boolean => this.lastSupported
  private listeners = new Set<() => void>()
  available = (): boolean => this.connection !== null
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  attach(agent: ClientContext, endpoint: RuntimeEndpoint | undefined, support: unknown, operations: unknown): void {
    this.detach()
    this.lastSupported = false
    this.listeners.forEach(listener => listener())
    const value = support as { version?: unknown; maxBytes?: unknown } | undefined
    const recovery = operations as { version?: unknown; methods?: unknown } | undefined
    if (recovery?.version !== 1 || !Array.isArray(recovery.methods) || !recovery.methods.every(method => typeof method === 'string') || !recovery.methods.includes(CAPABILITY_INVOKE_METHOD)) return
    if (endpoint?.target?.transport === 'relay' && (!['session:read', 'session:control', 'files:read', 'files:write'].every(scope => endpoint.scopes?.includes(scope)))) return
    if (!endpoint?.target || value?.version !== 2 || !Number.isSafeInteger(value.maxBytes) || Number(value.maxBytes) < 1 || Number(value.maxBytes) > CAPABILITY_WRITE_MAX_BYTES) return
    this.lastSupported = true
    this.connection = { agent, endpoint, limit: Number(value.maxBytes), abort: new AbortController() }
    this.listeners.forEach(listener => listener())
  }
  detach(): void { this.connection?.abort.abort(); this.connection = null; this.listeners.forEach(listener => listener()) }
  async submit(agent: ClientContext, method: string, params: Record<string, unknown>) {
    const current = this.connection
    if (!current || current.agent !== agent) throw new Error(ErrorCode.remoteHostUnsupported)
    const check = () => { if (this.connection !== current) throw new Error(ErrorCode.deviceTargetChanged) }
    if (method !== CAPABILITY_INVOKE_METHOD || typeof params.server !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(params.server)) throw new Error(ErrorCode.invalidOperationResponse)
    const meta = params._meta as { operationId?: string } | undefined
    const body = { jsonrpc: '2.0', id: meta?.operationId, method: 'tools/call', params: { name: params.tool, arguments: { ...(params.arguments as Record<string, unknown>), sessionId: params.sessionId }, _meta: { monkeyaiOperation: { operationId: meta?.operationId, ...(params.expectedRevision === undefined ? {} : { expectedRevision: params.expectedRevision }), ...(params.expectedStateRevision === undefined ? {} : { expectedStateRevision: params.expectedStateRevision }) } } } }
    if (new TextEncoder().encode(JSON.stringify(body)).byteLength > current.limit) throw new Error('capability_write_too_large')
    const value = await readRuntimeJSON(current.endpoint, `cap/${params.server}/mcp`, body, { check, signal: current.abort.signal, maxBytes: 64 * 1024, timeoutMs: 25_000, failed: ErrorCode.outcomeUnknown, tooLarge: ErrorCode.invalidOperationResponse }) as { jsonrpc?: unknown; id?: unknown; result?: { structuredContent?: { operation?: unknown } } }
    if (value?.jsonrpc !== '2.0' || value.id !== body.id || !value.result?.structuredContent?.operation) throw new Error(ErrorCode.invalidOperationResponse)
    // 设备、会话和终态均由持有原始请求的 ClientOperations 核对。
    return value.result.structuredContent.operation
  }
}
export const clientCapabilityWrites = new ClientCapabilityWrites()
