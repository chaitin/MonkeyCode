/**
 * [INPUT]: 依赖可信窗口端点、目录能力和 ACP 请求。
 * [OUTPUT]: 协商浏览及创建能力，校验目标与连接代次后返回目录结果。
 * [POS]: 远程目录协调器；创建不自动重试，失败不回落到控制端文件系统。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ClientContext } from '@agentclientprotocol/sdk'
import { checkedDirectoryCreated, checkedDirectoryPage, DIRECTORY_PAGE_ENTRIES, ErrorCode, parseDeviceIdentity, type DeviceIdentity, type DirectoryCreated, type DirectoryCreateRequest, type DirectoryPage, type DirectoryRequest, type RuntimeEndpoint } from '@monkeyai/protocol'

interface Connection { agent: ClientContext; target: DeviceIdentity; available: boolean; canCreate: boolean }
export class ClientDirectories {
  private connection: Connection | null = null
  private listeners = new Set<() => void>()
  private available = false
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  getSnapshot = (): boolean => this.available
  getCreateSnapshot = (): boolean => Boolean(this.available && this.connection?.canCreate)
  private publish(): void {
    this.available = Boolean(this.connection?.available)
    for (const listener of this.listeners) listener()
  }
  attach(agent: ClientContext, endpoint: RuntimeEndpoint | undefined, support: unknown): void {
    this.detach()
    if (endpoint?.target?.transport !== 'relay') return
    const value = support as { version?: unknown; maxPageEntries?: unknown; canCreate?: unknown } | null
    const target = parseDeviceIdentity({ serverId: endpoint.target.serverId, userId: endpoint.target.userId, machineId: endpoint.target.machineId })
    this.connection = { agent, target, available: value?.version === 1 && Number.isSafeInteger(value.maxPageEntries) && Number(value.maxPageEntries) > 0 && Number(value.maxPageEntries) <= DIRECTORY_PAGE_ENTRIES, canCreate: value?.canCreate === true }
    this.publish()
  }
  detach(): void { this.connection = null; this.publish() }
  async create(agent: ClientContext, request: DirectoryCreateRequest): Promise<DirectoryCreated> {
    const connection = this.connection
    if (!connection?.available || !connection.canCreate) throw new Error(ErrorCode.directoriesUnavailable)
    if (connection.agent !== agent) throw new Error(ErrorCode.deviceTargetChanged)
    const value = await agent.request('_monkeyai/directories/create', request)
    if (this.connection !== connection) throw new Error(ErrorCode.deviceTargetChanged)
    return checkedDirectoryCreated(value, connection.target)
  }
  async list(agent: ClientContext, request: DirectoryRequest = {}): Promise<DirectoryPage> {
    const connection = this.connection
    if (!connection?.available) throw new Error(ErrorCode.directoriesUnavailable)
    if (connection.agent !== agent) throw new Error(ErrorCode.deviceTargetChanged)
    const value = await agent.request('_monkeyai/directories/list', request)
    if (this.connection !== connection) throw new Error(ErrorCode.deviceTargetChanged)
    const page = checkedDirectoryPage(value, connection.target, request.offset)
    if (request.offset && (page.path !== request.path || page.revision !== request.revision)) throw new Error(ErrorCode.directoryChanged)
    return page
  }
}
export const clientDirectories = new ClientDirectories()
