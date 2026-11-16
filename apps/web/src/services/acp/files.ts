/**
 * [INPUT]: 依赖可信运行时端点、ACP 文件签发和宿主字节读取。
 * [OUTPUT]: 合并文件签发，提供正文预览、鉴权媒体地址、Blob 读取和保存；消费者显式释放媒体地址。
 * [POS]: 远程文件消费协调器；缓存不含 ticket，宿主逐次取得当前票据读取文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { HostFiles, OfficePreviewHost, WorkspaceScope } from '@monkeyai/host-bridge'
import { checkedDeviceFileLink, deviceFileKey, deviceKey, ErrorCode, parseDeviceFileRef, parseDeviceIdentity, type DeviceFileLink, type DeviceFileRef, type DeviceIdentity, type FileLinkSupport, type FilePurpose, type RuntimeEndpoint, type SessionFilePreview } from '@monkeyai/protocol'
import { host } from '@/services/host'

interface Connection { agent: ClientContext; target: DeviceIdentity; endpoint: Pick<RuntimeEndpoint, 'httpBase' | 'filesOrigin'>; support: FileLinkSupport | null }
interface Cached { link: DeviceFileLink; deadline: number }
interface FileRequest { sessionId: string; path: string; fileRef?: DeviceFileRef }
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const codeOf = (error: unknown): string => {
  const value = error instanceof Error ? error.message : typeof error === 'string' ? error : object(error) && typeof error.message === 'string' ? error.message : ''
  return value.replace(/^Error invoking remote method '[^']+': /, '').replace(/^Error: /, '')
}

export class ClientFiles {
  private connection: Connection | null = null
  private remote = false
  private scope = ''
  private cached = new Map<string, Cached>()
  private aliases = new Map<string, string>()
  private pending = new Map<string, Promise<DeviceFileLink>>()
  private unsubscribe: (() => void) | null = null
  private resources = new Set<string>()
  constructor(private readonly native: HostFiles, private readonly now: () => number = () => performance.now()) {}

  attach(agent: ClientContext, endpoint: RuntimeEndpoint | undefined, value: unknown): void {
    this.detach()
    this.remote = endpoint?.target?.transport === 'relay'
    this.scope = this.remote && endpoint?.target ? deviceKey(endpoint.target) : ''
    if (!this.remote || !endpoint?.target) return
    const support = object(value) && value.version === 1 && value.scope === 'file' && Array.isArray(value.purposes) && value.purposes.includes('resource') && value.purposes.includes('download') ? value as unknown as FileLinkSupport : null
    const target = parseDeviceIdentity({ serverId: endpoint.target.serverId, userId: endpoint.target.userId, machineId: endpoint.target.machineId })
    this.connection = { agent, target, endpoint: { httpBase: endpoint.httpBase, filesOrigin: endpoint.filesOrigin }, support }
    const connection = this.connection
    this.unsubscribe = this.native?.onLinkRequest?.(async request => {
      this.current(connection)
      const fileRef = parseDeviceFileRef(request.fileRef)
      if (deviceKey(fileRef) !== deviceKey(connection.target)) throw new Error(ErrorCode.deviceTargetChanged)
      return this.link(agent, { sessionId: fileRef.sessionId, path: fileRef.path, fileRef }, request.purpose ?? 'resource', request.refresh)
    }) ?? null
  }
  detach(): void { this.unsubscribe?.(); this.unsubscribe = null; this.connection = null; this.cached.clear(); this.aliases.clear(); this.pending.clear() }
  isRemote(): boolean { return this.remote }
  scopeKey(): string { return this.scope }
  private current(connection: Connection): void { if (this.connection !== connection) throw new Error(ErrorCode.deviceTargetChanged) }
  private available(agent: ClientContext): Connection {
    const connection = this.connection
    if (!connection || !connection.support || !this.native) throw new Error(ErrorCode.remoteFilesUnavailable)
    if (connection.agent !== agent) throw new Error(ErrorCode.deviceTargetChanged)
    return connection
  }
  private checkedRequest(connection: Connection, request: FileRequest): FileRequest {
    if (!request.fileRef) return request
    const fileRef = parseDeviceFileRef(request.fileRef)
    if (deviceKey(fileRef) !== deviceKey(connection.target) || fileRef.sessionId !== request.sessionId) throw new Error(ErrorCode.deviceTargetChanged)
    return { ...request, fileRef }
  }
  private key(connection: Connection, request: FileRequest, purpose: FilePurpose): string {
    let ref = request.fileRef
    if (!ref) { try { ref = parseDeviceFileRef({ ...connection.target, sessionId: request.sessionId, path: request.path }) } catch { /* 由目标归一化旧路径。 */ } }
    const key = JSON.stringify([deviceKey(connection.target), request.sessionId, ref ? deviceFileKey(ref) : request.path, purpose])
    return this.aliases.get(key) ?? key
  }
  async link(agent: ClientContext, request: FileRequest, purpose: FilePurpose = 'resource', refresh = false): Promise<DeviceFileLink> {
    const connection = this.available(agent)
    request = this.checkedRequest(connection, request)
    const key = this.key(connection, request, purpose)
    const cached = this.cached.get(key)
    if (!refresh && cached && this.now() < cached.deadline) return cached.link
    const existing = this.pending.get(key)
    if (existing) return existing
    const started = this.now()
    const task = (async () => {
      let expected = request.fileRef
      if (!expected) {
        try { expected = parseDeviceFileRef({ ...connection.target, sessionId: request.sessionId, path: request.path }) } catch { /* 旧 file URI 仅交给执行设备归一化。 */ }
      }
      const value = request.fileRef
        ? await agent.request('_monkeyai/files/link', { fileRef: request.fileRef, purpose })
        : await agent.request('_monkeyai/workspace/link', { sessionId: request.sessionId, path: request.path, purpose })
      this.current(connection)
      const link = checkedDeviceFileLink(value, connection.target, connection.endpoint, purpose, expected)
      if (link.fileRef.sessionId !== request.sessionId) throw new Error(ErrorCode.invalidFileLink)
      const deadline = started + link.expires_in * 1000 - 1000
      if (this.now() >= deadline) throw new Error(ErrorCode.fileGrantExpired)
      if (this.cached.size >= 128) this.cached.delete(this.cached.keys().next().value!)
      const canonical = this.key(connection, { ...request, fileRef: link.fileRef }, purpose)
      if (canonical !== key) {
        if (this.aliases.size >= 128) this.aliases.delete(this.aliases.keys().next().value!)
        this.aliases.set(key, canonical)
      }
      this.cached.set(canonical, { link, deadline })
      return link
    })().finally(() => { if (this.pending.get(key) === task) this.pending.delete(key) })
    this.pending.set(key, task)
    return task
  }

  async preview(agent: ClientContext, request: FileRequest, sessionPreview?: { toolCallId?: string; messageId?: string }): Promise<SessionFilePreview> {
    if (!this.remote) {
      if (request.fileRef) throw new Error(ErrorCode.deviceTargetChanged)
      return agent.request<SessionFilePreview>(sessionPreview ? '_monkeyai/session/files/preview' : '_monkeyai/workspace/read', { sessionId: request.sessionId, path: request.path, ...sessionPreview })
    }
    const connection = this.available(agent)
    request = this.checkedRequest(connection, request)
    const metadata = sessionPreview ? await agent.request<SessionFilePreview>('_monkeyai/session/files/preview', { sessionId: request.sessionId, path: request.path, ...sessionPreview, metadataOnly: true }) : undefined
    this.current(connection)
    let link = await this.link(agent, request)
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await this.native.preview(link)
        this.current(connection)
        if (result.path !== link.fileRef.path) throw new Error(ErrorCode.invalidFileLink)
        return { ...result, ...(metadata?.tool ? { tool: metadata.tool } : {}) }
      } catch (error) {
        this.current(connection)
        if (attempt !== 0 || codeOf(error) !== ErrorCode.fileGrantExpired) throw error
        link = await this.link(agent, { ...request, fileRef: link.fileRef }, 'resource', true)
      }
    }
  }

  /** 图片、音频和视频共用宿主代理，设备票据不进入 DOM 或 Fetch 参数。 */
  async resourceUrl(agent: ClientContext, request: FileRequest, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted()
    if (!this.remote) {
      if (request.fileRef) throw new Error(ErrorCode.deviceTargetChanged)
      const { url } = await agent.request<{ url: string }>('_monkeyai/workspace/link', { sessionId: request.sessionId, path: request.path })
      signal?.throwIfAborted()
      return url
    }
    const connection = this.available(agent)
    const link = await this.link(agent, request)
    signal?.throwIfAborted()
    const url = await this.native.media(link)
    try { this.current(connection); signal?.throwIfAborted() }
    catch (error) { await this.native.releaseMedia(url).catch(() => {}); throw error }
    this.resources.add(url)
    return url
  }

  releaseResource(url: string): void {
    if (this.resources.delete(url)) void this.native.releaseMedia(url).catch(() => {})
  }

  async readBlob(agent: ClientContext, request: FileRequest, signal?: AbortSignal): Promise<Blob> {
    const connection = this.remote ? this.available(agent) : null
    const url = await this.resourceUrl(agent, request, signal)
    try {
      const response = await fetch(url, { signal })
      if (!response.ok) throw new Error(`file_read_failed: HTTP ${response.status}`)
      const blob = await response.blob()
      if (connection) this.current(connection)
      signal?.throwIfAborted()
      return blob
    } finally { this.releaseResource(url) }
  }

  async save(agent: ClientContext, request: FileRequest, signal?: AbortSignal): Promise<boolean> {
    const connection = this.available(agent)
    signal?.throwIfAborted()
    let link = await this.link(agent, request, 'download')
    signal?.throwIfAborted()
    const id = await this.native.chooseSave(link.fileRef)
    if (!id) return false
    const cancel = () => { void this.native.cancel(id).catch(() => {}) }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      signal?.throwIfAborted()
      this.current(connection)
      for (let attempt = 0; ; attempt++) {
        try { await this.native.save(id, link); signal?.throwIfAborted(); this.current(connection); return true }
        catch (error) {
          this.current(connection)
          if (attempt !== 0 || codeOf(error) !== ErrorCode.fileGrantExpired) throw error
          link = await this.link(agent, { ...request, fileRef: link.fileRef }, 'download', true)
        }
      }
    } finally { signal?.removeEventListener('abort', cancel); await this.native.cancel(id).catch(() => {}) }
  }

  async office(agent: ClientContext, scope: WorkspaceScope, path: string, preview: OfficePreviewHost, fileRef?: DeviceFileRef): Promise<{ id: string; url: string }> {
    if (!this.remote) {
      if (fileRef) throw new Error(ErrorCode.deviceTargetChanged)
      return preview.create(scope, path)
    }
    const connection = this.available(agent), request = { sessionId: scope.sessionId, path, fileRef }
    let link = await this.link(agent, request, 'download')
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await preview.create(scope, link.fileRef.path, link)
        try { this.current(connection); return result }
        catch (error) { await preview.revoke(result.url).catch(() => {}); throw error }
      } catch (error) {
        this.current(connection)
        if (attempt !== 0 || codeOf(error) !== ErrorCode.fileGrantExpired) throw error
        link = await this.link(agent, { ...request, fileRef: link.fileRef }, 'download', true)
      }
    }
  }
}

export const clientFiles = new ClientFiles(host.files)
