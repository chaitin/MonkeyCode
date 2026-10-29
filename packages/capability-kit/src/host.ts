/**
 * [INPUT]: 依赖 ACP 客户端、能力协议与调用方提供的 WebSocket 构造器。
 * [OUTPUT]: 提供 CapabilityHost，注册能力、应答会话请求并转发设备状态；首次连接及重连就绪后通知宿主重读状态。
 * [POS]: 能力进程到 runtime 的连接边界；不选择宿主传输实现，连接代次隔离迟到通知。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import * as acp from '@agentclientprotocol/sdk'
import { createWebSocketStream } from '@agentclientprotocol/sdk/experimental/ws-client'
import { runtimeAcpTarget, type CapabilityManifest, type CapabilitySessionRequest, type RuntimeEndpoint } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'

// 能力进程（docs/RUNTIME-ARCHITECTURE.md 第 4 节；main 与 design-provider 都是）：以 ACP 客户端身份连 runtime 的 /acp，
// 注册自己提供的能力，应答会话生命周期与引擎重启请求，并订阅会话删除。runtime 每次就绪给出新地址就重连；连接意外断开按退避重连。

export interface CapabilityProvider {
  readonly id: string
  /** 当前清单；null 表示此刻提供不了（例如还没有登录的账号） */
  manifest(): CapabilityManifest | null
  session?(request: CapabilitySessionRequest): unknown | Promise<unknown>
  /** 引擎重启：作废旧凭据。之后由宿主按新清单重新注册 */
  reset?(): void | Promise<void>
}

export interface CapabilityHostOptions {
  /** initialize 里的客户端名，写进 runtime 日志 */
  name: string
  providers: CapabilityProvider[]
  onSessionDeleted(sessionId: string): void
  /** 设备状态变化或连接恢复：调用方重新读取当前状态，补齐断连期间遗漏的通知。 */
  onDeviceRemoteChanged?(): void
  /** 账号或凭据切换：按旧身份派生的缓存要作废（设计资源 token、config、快照） */
  onAuthChanged?(): void
  log(line: string): void
  /** 宿主必须显式提供传输实现；工具包不读取全局 WebSocket。 */
  WebSocket: typeof WebSocket
}

const RECONNECT_MIN_MS = 500
const RECONNECT_MAX_MS = 10_000

export class CapabilityHost {
  private readonly options: CapabilityHostOptions
  private endpoint: RuntimeEndpoint | null = null
  private connection: acp.ClientConnection | null = null
  private ready: Promise<void> | null = null
  private generation = 0
  private failures = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  /** 各能力最近一次注册成功的清单，用来判断要不要重新注册 */
  private readonly registered = new Map<string, string>()

  constructor(options: CapabilityHostOptions) {
    this.options = options
  }

  /** 后来才准备好的能力（例如渲染能力等工作区宿主建好）：加入并在连接上注册 */
  addProvider(provider: CapabilityProvider): void {
    if (!this.options.providers.some(item => item.id === provider.id)) this.options.providers.push(provider)
    this.refresh(provider.id)
  }

  /** runtime 就绪：连到它给出的地址 */
  connect(endpoint: RuntimeEndpoint): void {
    if (this.endpoint && this.endpoint.httpBase === endpoint.httpBase && this.endpoint.token === endpoint.token && this.connection) return
    this.disconnect()
    this.endpoint = endpoint
    this.failures = 0
    this.open()
  }

  /** runtime 停了：断开，不再重连 */
  disconnect(): void {
    this.generation++
    this.endpoint = null
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.registered.clear()
    const connection = this.connection
    this.connection = null
    this.ready = null
    connection?.close()
  }

  /** 以能力进程的连接向 runtime 发一个请求（例如查会话的工作目录）；还没连上时等一会儿 */
  async request<T>(method: string, params: unknown, timeoutMs = 10_000): Promise<T> {
    const deadline = Date.now() + timeoutMs
    while (!this.ready || !this.connection) {
      if (!this.endpoint || Date.now() > deadline) throw new Error('runtime_unavailable')
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    const connection = this.connection
    await this.ready
    return connection.agent.request<T>(method, params)
  }

  /** 能力的清单变了（凭据轮换、可用性变化）：按新清单重新注册，或者注销 */
  refresh(id?: string): void {
    const ready = this.ready, connection = this.connection
    if (!ready || !connection) return
    void ready.then(() => this.sync(connection, id)).catch(error => this.options.log(`[capabilities] refresh failed: ${String(error)}`))
  }

  private open(): void {
    const endpoint = this.endpoint
    if (!endpoint) return
    const generation = ++this.generation
    const target = runtimeAcpTarget(endpoint)
    const stream = createWebSocketStream(target.url, { protocols: target.protocols, WebSocket: this.options.WebSocket as never })
    const connection = acp
      .client({ name: this.options.name })
      .onRequest(M.capabilitySession.name, (p) => p as CapabilitySessionRequest, async ({ params }) => {
        const provider = this.options.providers.find(item => item.id === params.capability)
        if (!provider?.session) throw acp.RequestError.resourceNotFound(params.capability)
        return (await provider.session(params)) ?? {}
      })
      .onRequest(M.capabilityReset.name, (p) => p as { capability: string }, async ({ params }) => {
        const provider = this.options.providers.find(item => item.id === params.capability)
        if (!provider) throw acp.RequestError.resourceNotFound(params.capability)
        await provider.reset?.()
        // 应答之前换上新凭据：runtime 等这个应答，之后才按新清单装配会话
        this.registered.delete(provider.id)
        await this.sync(connection, provider.id)
        return {}
      })
      .onNotification(M.sessionDeleted.name, (p) => p as { sessionId: string }, ({ params }) => {
        if (typeof params.sessionId === 'string') this.options.onSessionDeleted(params.sessionId)
      })
      .onNotification(M.deviceRemoteChanged.name, () => ({}), () => {
        if (generation === this.generation) this.options.onDeviceRemoteChanged?.()
      })
      .onNotification(M.authChanged.name, () => ({}), () => {
        if (generation === this.generation) this.options.onAuthChanged?.()
      })
      .connect(stream)
    this.connection = connection
    this.ready = (async () => {
      await connection.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { _meta: { role: 'capability' } },
        clientInfo: { name: this.options.name, version: '1' },
      })
      if (generation !== this.generation) return
      this.failures = 0
      await this.sync(connection)
      if (generation === this.generation) this.options.onDeviceRemoteChanged?.()
    })()
    this.ready.catch(error => this.options.log(`[capabilities] runtime connection failed: ${String(error)}`))
    void connection.closed.then(() => {
      if (generation !== this.generation) return
      this.connection = null
      this.ready = null
      this.registered.clear()
      // runtime 还在（同一个地址）却断了：退避后重连；runtime 换了进程会经 connect() 给新地址
      const delay = Math.min(RECONNECT_MIN_MS * 2 ** this.failures++, RECONNECT_MAX_MS)
      this.timer = setTimeout(() => { this.timer = null; if (generation === this.generation) this.open() }, delay)
    })
  }

  private async sync(connection: acp.ClientConnection, only?: string): Promise<void> {
    for (const provider of this.options.providers) {
      if (only && provider.id !== only) continue
      const manifest = provider.manifest()
      const text = manifest ? JSON.stringify(manifest) : null
      if ((this.registered.get(provider.id) ?? null) === text) continue
      if (manifest) await connection.agent.request(M.capabilitiesRegister.name, { manifest })
      else if (this.registered.has(provider.id)) await connection.agent.request(M.capabilitiesUnregister.name, { id: provider.id })
      if (text) this.registered.set(provider.id, text)
      else this.registered.delete(provider.id)
    }
  }
}
