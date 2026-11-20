/**
 * [INPUT]: 依赖执行端 MCP 命令协商、固定设备身份与有界 JSON 读取。
 * [OUTPUT]: 提交已持久保存的能力命令，返回持久受理记录；公开目标设备声明的设计工具、目录读权限、提供方在线状态与最后协商布局。
 * [POS]: 设计写入传输适配；不自动重发，不在远程降级为本机调用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ClientContext } from '@agentclientprotocol/sdk'
import { CAPABILITY_INVOKE_METHOD, CAPABILITY_WRITE_MAX_BYTES, ErrorCode, DESIGN_UI_MCP_NAME, DESIGN_WRITE_MCP_NAME, type CapabilitiesSnapshot, type CapabilityStatus, type RuntimeEndpoint } from '@monkeyai/protocol'
import { readRuntimeJSON } from '@/services/host/runtime-read'
interface Connection { agent: ClientContext; endpoint: RuntimeEndpoint; limit: number; abort: AbortController }
class ClientCapabilityWrites {
  private connection: Connection | null = null
  private lastSupported = false
  supported = (): boolean => this.lastSupported
  private current: { agent: ClientContext; endpoint: RuntimeEndpoint; limit: number; revision: number; sequence: number } | null = null
  private catalog = false
  private tools?: string[]
  supportsTool = (tool: string): boolean => this.tools === undefined || this.tools.includes(tool)
  private imagesOnly = false
  private failure: 'device' | 'permissions' | 'remoteUnavailable' = 'remoteUnavailable'
  reason = () => this.failure
  catalogAvailable = (): boolean => this.catalog
  imageOnly = (): boolean => this.imagesOnly
  private listeners = new Set<() => void>()
  available = (): boolean => this.connection !== null
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  private announce() { this.listeners.forEach(listener => listener()) }
  attach(agent: ClientContext, endpoint: RuntimeEndpoint | undefined, support: unknown, operations: unknown, design?: Partial<CapabilityStatus>): void {
    this.detach()
    const value = support as { version?: unknown; maxBytes?: number } | undefined
    const recovery = operations as { version?: unknown; methods?: unknown } | undefined
    const valid = recovery?.version === 1 && Array.isArray(recovery.methods) && recovery.methods.every(method => typeof method === 'string') && recovery.methods.includes(CAPABILITY_INVOKE_METHOD)
    const limit = value?.maxBytes ?? 0
    this.current = endpoint?.target ? { agent, endpoint, revision: -1, sequence: 0, limit: valid && value?.version === 2 && Number.isSafeInteger(limit) && limit > 0 && limit <= CAPABILITY_WRITE_MAX_BYTES ? limit : 0 } : null
    this.apply(design)
  }
  private apply(design?: Partial<CapabilityStatus>) {
    const previous = [this.catalog, this.imagesOnly, this.lastSupported, this.failure, this.connection]
    const current = this.current
    const remote = current?.endpoint.target?.transport === 'relay'
    const list = design?.remoteTools?.[DESIGN_UI_MCP_NAME]
    const tools = Array.isArray(list) ? list : undefined
    this.tools = design?.remoteTools === undefined ? undefined : tools ?? []
    const registered = Array.isArray(design?.servers) && design.servers.includes(DESIGN_UI_MCP_NAME)
    const commands = !!registered && design?.servers?.includes(DESIGN_WRITE_MCP_NAME) === true
    // 旧版未返回逐工具清单。仅完整命令提供方具备无需会话的目录读取。
    const readable = !!registered && (design?.remoteTools === undefined ? commands : tools?.includes('design_catalog') === true)
    const permission = (scope: string) => current?.endpoint.scopes?.some(item => item === scope)
    this.catalog = !!current && (!remote || (readable && !!permission('session:read') && !!permission('files:read')))
    this.imagesOnly = !!remote && !!tools && tools.includes('canvas_create_image') && !tools.includes('canvas_create_video')
    const canWrite = !remote || ['session:read','session:control','files:read','files:write'].every(permission)
    // 引擎在首次创建会话时按需启动。已知冲突或无响应才阻止创建。
    const executable = readable && commands && design?.state !== 'degraded' && (design?.available !== false || design.reason === 'engine_not_started')
    this.lastSupported = !!current?.limit && canWrite && (!remote || !!executable)
    this.failure = !remote ? 'remoteUnavailable' : !readable ? 'device' : !canWrite ? 'permissions' : 'remoteUnavailable'
    if (current && this.lastSupported && !this.connection) this.connection = { ...current, abort: new AbortController() }
    if (!this.lastSupported) { this.connection?.abort.abort(); this.connection = null }
    const next = [this.catalog, this.imagesOnly, this.lastSupported, this.failure, this.connection]
    if (next.some((value, index) => value !== previous[index])) this.announce()
  }
  update(snapshot: CapabilitiesSnapshot) {
    const current = this.current
    if (current?.endpoint.target?.transport !== 'relay' || !Number.isSafeInteger(snapshot?.revision) || snapshot.revision < current.revision || !Array.isArray(snapshot.capabilities)) return
    current.sequence++
    current.revision = snapshot.revision
    this.apply(snapshot.capabilities.find(item => item?.id === 'design'))
  }
  async refresh() {
    const current = this.current
    if (current?.endpoint.target?.transport !== 'relay') return
    const sequence = ++current.sequence
    try {
      const snapshot = await current.agent.request<CapabilitiesSnapshot>('_monkeyai/capabilities/list', {})
      if (current === this.current && (sequence === current.sequence || snapshot.revision > current.revision)) this.update(snapshot)
    } catch { /* 握手已有初始快照；后续注册变化会再次投递。 */ }
  }
  detach(): void { this.current = null; this.catalog = false; this.connection?.abort.abort(); this.connection = null; this.announce() }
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
