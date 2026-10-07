import { rm, rmdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import {
  PROTOCOL_VERSION,
  RequestError,
  agent,
  methods,
  type AgentApp,
} from '@agentclientprotocol/sdk'
import type { DesignCatalogDetailRequest, DesignCatalogRequest } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M, InvalidParams, type MethodSpec } from '@monkeyai/protocol/methods'
import type { CapabilitiesSnapshot, SessionDeleteOptions, SessionInfo, SessionsDeleteResult } from '@monkeyai/protocol'
import { CapabilityConflictError, CapabilityRegistry } from './capabilities/registry.ts'
import { CapabilitySessions } from './capabilities/sessions.ts'
import { WorkspaceFiles } from './http/files.ts'
import type { BillingClient } from './server/billing-client.ts'
import type { FeedbackClient } from './server/feedback-client.ts'
import type { Engine } from './engines/types.ts'
import * as config from './engines/ohmyagent/config.ts'
import type { ConfigSync } from './sync/config-sync.ts'
import { connectorName, type ResourceSync } from './sync/resources.ts'
import { ResourceLibrary, serverSkillId } from './sync/resource-library.ts'
import type { ResourceClient } from './server/resource-client.ts'
import { ClientRegistry } from './server/client-registry.ts'
import { SessionManager } from './server/session-manager.ts'
import { type LocalConfig, type McpServer } from './store/local-config.ts'
import { ModelRegistry, validateThinking } from './models.ts'
import { DiscoveryError, discoverModels, testModelRequest } from './server/model-discovery.ts'
import { SessionStore } from './store/sessions.ts'
import { PROJECT_ERRORS, ProjectStore, folderAvailable } from './store/projects.ts'
import { previewSessionFile } from './store/file-preview.ts'
import { listWorkspace, readWorkspaceFile, workspaceChanges, workspaceDiff } from './store/workspace-files.ts'
import { searchWorkspace } from './store/workspace-search.ts'
import { inspectSkillImports } from './store/skill-import.ts'
import type { DesignProvider } from './server/design-task.ts'
import { loadDesignCatalog, loadDesignCatalogDetail } from './server/design-catalog.ts'
import { DesignCanvasService } from './server/design-canvas.ts'
import { MediaMcpServer } from './media/media-mcp.ts'
import { MediaService } from './media/media-service.ts'
import { CanvasMcpServer } from './server/canvas-mcp.ts'
import { DesignPreviewCoordinator } from './server/design-preview.ts'
import { MediaArtifactStore } from './store/media.ts'
import { BUILTIN_DESIGN_EXPERT_ID } from './builtin/design-expert-resource.ts'
import { probeMcpServer } from './server/mcp-probe.ts'

// MonkeyAI 运行时：对客户端讲 ACP，对内驱动 Engine。
// 这里只有 ACP 方法路由和组合根；会话生命周期在 SessionManager，资源协调在 SessionResources，
// 审批投递在 ApprovalQueue，连接登记在 ClientRegistry。原始引擎消息先落日志并生成展示投影；仅在客户端出口转换成 ACP。

export const RUNTIME_VERSION = '0.1.0'
/** 关停时给会话收尾的总预算；加上引擎 stop 的 6s 必须小于宿主的 10s 强杀 */
const CLOSE_SESSIONS_TIMEOUT_MS = 2_500
/** 批量删除的并发上限：每个会话的收尾都可能要等引擎取消和销毁 */
const DELETE_CONCURRENCY = 4

/** 方法表条目 → onRequest 的 (方法名, 参数校验) 两个参数；校验失败以 ACP invalidParams 返回 */
function spec<P>(entry: MethodSpec<P>): [string, (params: unknown) => P] {
  return [entry.name, (params) => {
    try {
      return entry.params(params)
    } catch (error) {
      if (error instanceof InvalidParams) throw RequestError.invalidParams({ reason: error.reason })
      throw error
    }
  }]
}

/** 项目存储用原因码当 message；原样抛出会被 ACP 包成 Internal error，界面只能显示信封。
 * 意料之外的错误（文件损坏、写入失败）不在表里，保持原样上报。 */
function projectRequest<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    const reason = error instanceof Error ? error.message : ''
    if (PROJECT_ERRORS.includes(reason)) throw RequestError.invalidParams({ reason })
    throw error
  }
}

function bounded<T>(task: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined
  const limit = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms)
  })
  return Promise.race([task, limit]).finally(() => clearTimeout(timer))
}

export interface RuntimeOptions {
  billing?: BillingClient
  /** 用户反馈上传；本地 profile 没有 */
  feedback?: FeedbackClient
  engine: Engine
  profileDir: string
  /** 团队配置同步；本地 profile 没有 */
  configSync?: ConfigSync
  resourceSync?: ResourceSync
  /** 本机偏好和 MCP；模型配置只驻留服务端目录的内存视图 */
  local: LocalConfig
  log?: (line: string) => void
  onSessionDeleted?: (sessionId: string) => void
  /** 退出登录：撤销网关密钥与 OAuth token、删除凭据文件；本地 profile 没有 */
  logout?: () => Promise<void>
  /** Host-owned bridge to OhMyDesign. Omitted until MonkeyCode exposes the authenticated API. */
  designProvider?: DesignProvider
  mediaFetch?: typeof globalThis.fetch
}

export class Runtime {
  private readonly billing?: BillingClient
  private readonly feedback?: FeedbackClient
  readonly app: AgentApp
  readonly profileDir: string
  private readonly engine: Engine
  private readonly configSync: ConfigSync | null
  private readonly resources: ResourceSync | null
  private readonly local: LocalConfig
  private readonly models: ModelRegistry
  private readonly library: ResourceLibrary
  private readonly store: SessionStore
  private readonly designCanvas: DesignCanvasService
  private readonly canvasMcp: CanvasMcpServer
  private readonly mediaService: MediaService
  private readonly mediaMcp: MediaMcpServer
  private readonly designPreview: DesignPreviewCoordinator
  private readonly projects: ProjectStore
  private readonly clients: ClientRegistry
  private readonly sessions: SessionManager
  private readonly log: (line: string) => void
  private readonly onSessionDeleted?: (sessionId: string) => void
  private readonly logout?: () => Promise<void>
  private readonly capabilityRegistry = new CapabilityRegistry()
  private readonly capabilities: CapabilitySessions
  /** /files 的签名地址；本机 HTTP 面起来后才有 */
  private files: { base: string; service: WorkspaceFiles } | null = null
  private closing = false
  private engineStarted: Promise<void> | null = null
  /** 进行中的本机 MCP 连接测试；关停时一并取消，不让子进程留下来 */
  private readonly mcpProbes = new Set<AbortController>()
  private configViewRevision = 0
  private readonly defaultSkillPreparations = new Map<string, AbortController>()

  constructor(opts: RuntimeOptions) {
    this.billing = opts.billing
    this.feedback = opts.feedback
    this.engine = opts.engine
    this.profileDir = opts.profileDir
    this.configSync = opts.configSync ?? null
    this.resources = opts.resourceSync ?? null
    this.local = opts.local
    this.log = opts.log ?? (() => {})
    this.models = new ModelRegistry(opts.local, this.configSync)
    this.library = new ResourceLibrary(opts.profileDir, opts.local, this.resources)
    this.store = new SessionStore(opts.profileDir, { onError: (id, error) => this.log(`session ${id} is unreadable and was skipped: ${error.message}`) })
    this.designCanvas = new DesignCanvasService(this.store)
    const mediaArtifacts = new MediaArtifactStore(this.store)
    this.mediaService = new MediaService({
      resolveModel: async () => {
        const resolve = () => {
          const model = this.configSync?.imageModel()
          const gateway = this.configSync?.gateway()
          const key = this.configSync?.key()
          if (!model || !gateway || !key) return null
          return {
            id: model.id,
            protocol: 'monkeyai_image' as const,
            baseUrl: gateway.base_url,
            apiKey: key.api_key,
            model: model.model,
          }
        }
        const current = resolve()
        if (current || !this.configSync) return current
        this.log(`media model unavailable; refreshing catalog image_models=${this.configSync.models().filter(model => model.kind === 'image').length} has_gateway=${Boolean(this.configSync.gateway())} has_api_key=${Boolean(this.configSync.key())}`)
        await this.configSync.refresh()
        const refreshed = resolve()
        if (!refreshed) this.log(`media model unavailable after refresh image_models=${this.configSync.models().filter(model => model.kind === 'image').length} has_gateway=${Boolean(this.configSync.gateway())} has_api_key=${Boolean(this.configSync.key())}`)
        return refreshed
      },
      readSource: (sessionId, sourcePath) => mediaArtifacts.read(sessionId, sourcePath),
      saveArtifact: (sessionId, input) => mediaArtifacts.save(sessionId, input),
      log: this.log,
      ...(opts.mediaFetch ? { fetch: opts.mediaFetch } : {}),
    })
    this.mediaMcp = new MediaMcpServer(this.mediaService, sessionId => {
      const session = this.store.get(sessionId)
      const message = this.store.userMessage(sessionId)
      const part = message?.parts.length === 1 ? message.parts[0] : undefined
      if (session?.design?.initialArtifactType !== 'logo' || part?.type !== 'text' || !part.text || part.text.length > 20_000) throw new Error('user_logo_prompt_unavailable')
      return part.text
    }, this.log)
    this.projects = new ProjectStore(opts.profileDir)
    this.onSessionDeleted = opts.onSessionDeleted
    this.logout = opts.logout
    this.clients = new ClientRegistry((key) => {
      this.capabilityRegistry.dropOwner(key)
      this.sessions.onClientClosed()
    })
    this.capabilities = new CapabilitySessions({ registry: this.capabilityRegistry, engine: this.engine, alive: (owner) => this.clients.alive(owner), log: this.log })
    // 能力上下线：告诉所有客户端，已激活的会话经热更新拿到新的服务列表
    this.capabilityRegistry.onChanged(() => {
      if (this.closing) return
      this.broadcast(M.capabilitiesChanged.name, this.capabilitiesSnapshot())
      void this.sessions.resources.apply().catch(error => this.log(String(error)))
    })
    this.designPreview = new DesignPreviewCoordinator((method, params) => this.broadcast(method, params))
    this.canvasMcp = new CanvasMcpServer(this.designCanvas, (sessionId, operation, document) => {
      this.log(`canvas changed session_id=${sessionId} canvas_id=${document.id} operation=${operation.type} nodes=${document.nodes.length}`)
      this.broadcast(M.designCanvasChanged.name, { sessionId, canvasId: document.id, operation, document })
    }, async (sessionId, nodeId, includeNodeIds, compositeMode) => {
      const target = await this.designCanvas.previewTarget(sessionId, nodeId, includeNodeIds, compositeMode)
      const renderScale = Math.min(1, 4096 / target.width, 4096 / target.height)
      const width = Math.max(64, Math.round(target.width * renderScale)), height = Math.max(64, Math.round(target.height * renderScale))
      const layers = target.layers?.map(layer => ({ ...layer, x: layer.x * renderScale, y: layer.y * renderScale, width: layer.width * renderScale, height: layer.height * renderScale }))
      const dataUrl = await this.designPreview.request({ sessionId, nodeId, path: target.path, width, height, ...(target.compositeMode ? { compositeMode: target.compositeMode } : {}), ...(layers ? { layers } : {}) })
      return this.designCanvas.savePreview(sessionId, nodeId, dataUrl, includeNodeIds?.length ? { width: target.width, height: target.height, sourceNodeIds: [nodeId, ...includeNodeIds] } : undefined)
    }, (sessionId, result) => {
      this.broadcast(M.designCanvasJuryChanged.name, {
        sessionId,
        nodeId: result.nodeId,
        round: result.round,
        composite: result.composite,
        mustFixCount: result.mustFixCount,
        passed: result.passed,
        reviewPath: result.reviewPath,
      })
    })
    this.sessions = new SessionManager({
      capabilities: this.capabilities,
      engine: this.engine,
      store: this.store,
      projects: this.projects,
      library: this.library,
      models: this.models,
      local: this.local,
      configSync: this.configSync,
      resources: this.resources,
      profileDir: this.profileDir,
      clients: this.clients,
      log: this.log,
      ensureEngine: () => this.ensureEngine(),
      closing: () => this.closing,
      designProvider: opts.designProvider,
      canvasMcp: this.canvasMcp,
      designCanvas: this.designCanvas,
      mediaMcp: this.mediaMcp,
    })
    this.configSync?.on('changed', () => void this.sessions.applyConfigChange().catch((error) => this.log((error as Error).message)))
    this.configSync?.on('status', () => this.broadcast(M.configChanged.name, {}))
    this.configSync?.on('resourcesChanged', () => void this.sessions.resources.apply().catch(error => this.log(String(error))))
    this.resources?.packages.on('changed', (state) => this.broadcast(M.skillPackagesChanged.name, state))
    this.app = this.buildApp()
    this.bindEngine()
    this.sessions.resources.refreshCatalogs()
  }

  // ---------- 引擎生命周期 ----------

  private ensureEngine(): Promise<void> {
    if (!this.engineStarted) {
      this.engineStarted = this.engine.start().then((info) => {
        this.log(`engine ready: ${info.name} ${info.version} protocol ${info.protocolVersion}`)
      })
      this.engineStarted.catch(() => {
        this.engineStarted = null
      })
    }
    return this.engineStarted
  }

  private async testMcp(server: McpServer) {
    const controller = new AbortController()
    this.mcpProbes.add(controller)
    try {
      return await probeMcpServer(server, { signal: controller.signal, clientInfo: { name: 'monkeyai', version: RUNTIME_VERSION } })
    } finally {
      this.mcpProbes.delete(controller)
    }
  }

  private async designCatalog(params: DesignCatalogRequest) {
    return loadDesignCatalog(this.local.mcpConfig(), params)
  }

  private async designCatalogDetail(params: DesignCatalogDetailRequest) {
    return loadDesignCatalogDetail(params.id)
  }

  private bindEngine(): void {
    this.engine.on('dropped', (count) => this.log(`engine dropped ${count} delta events`))
    this.engine.on('log', (line) => this.log(`[engine] ${line}`))
    this.engine.on('exit', (code) => {
      this.log(`engine exited (${code})`)
      this.engineStarted = null
    })
  }

  /** 重启引擎让新配置生效；有会话正在跑时拒绝，避免打断任务 */
  async restartEngine(): Promise<void> {
    const running = this.sessions.hasRunning()
    if (running) throw RequestError.invalidParams({ reason: 'sessions_running', count: running })
    await this.engine.stop()
    this.engineStarted = null
    this.sessions.resetForRestart()
    await this.ensureEngine()
  }

  async shutdown(): Promise<void> {
    for (const controller of this.defaultSkillPreparations.values()) controller.abort()
    for (const probe of this.mcpProbes) probe.abort(new Error('runtime is shutting down'))
    this.closing = true
    this.billing?.stop()
    this.feedback?.stop()
    this.configSync?.stop()
    // 会话收尾并发进行并设总预算：引擎假死时不能拖过宿主的强杀时限
    await bounded(this.sessions.closeAll(), CLOSE_SESSIONS_TIMEOUT_MS)
    this.store.flushAll()
    await this.engine.stop()
    this.designPreview.close()
    await this.canvasMcp.close()
    await this.mediaMcp.close()
  }

  /** 本机 HTTP 面起来了：开始签发 /files 地址 */
  attachHttp(httpBase: string): WorkspaceFiles {
    const service = new WorkspaceFiles(sessionId => this.store.get(sessionId)?.cwd)
    this.files = { base: httpBase, service }
    return service
  }

  private requireFiles(): { base: string; service: WorkspaceFiles } {
    if (!this.files) throw RequestError.invalidRequest({ reason: 'files_unavailable' })
    return this.files
  }

  /** 在线能力及各自此刻是否生效 */
  private capabilitiesSnapshot(): CapabilitiesSnapshot {
    const snapshot = this.capabilityRegistry.snapshot()
    const availability = this.capabilities.summary()
    return { ...snapshot, capabilities: snapshot.capabilities.map(status => ({ ...status, available: availability[status.id]?.available ?? false, ...(availability[status.id]?.reason ? { reason: availability[status.id].reason } : {}) })) }
  }

  /** /cap/<server>/mcp 的转发目标：已注册能力的服务地址与它登记的 headers；注册它的连接断了就没有 */
  capabilityTarget(server: string): { url: string; headers?: Record<string, string> } | undefined {
    const found = this.capabilityRegistry.server(server)
    if (!found || !this.clients.alive(found.capability.owner)) return undefined
    return { url: found.server.url, ...(found.server.headers ? { headers: found.server.headers } : {}) }
  }

  /** 进程即将异常退出时的同步收尾：把内存里的会话元信息落盘 */
  flush(): void {
    this.store.flushAll()
  }

  // ---------- ACP 应用 ----------

  private buildApp(): AgentApp {
    return (
      agent({ name: 'monkeyai-runtime' })
        .onConnect((conn) => this.clients.add(conn.client, conn.closed))
        .onRequest(methods.agent.initialize, ({ params, client }) => {
          this.clients.setMessageSnapshots(client, params.clientCapabilities?._meta?.messageSnapshots === true)
          this.clients.setCapabilityClient(client, params.clientCapabilities?._meta?.role === 'capability')
          return {
            protocolVersion: PROTOCOL_VERSION,
            agentCapabilities: {
              loadSession: true,
              promptCapabilities: { image: false, embeddedContext: true },
              sessionCapabilities: { list: {}, delete: {}, close: {} },
              // 在线能力：界面据此决定显示哪些入口
              _meta: { capabilities: Object.fromEntries(this.capabilityRegistry.snapshot().capabilities.map(({ id, ...status }) => [id, status])) },
            },
            agentInfo: { name: 'monkeyai-runtime', version: RUNTIME_VERSION },
          }
        })
        .onRequest(...spec(M.capabilitiesRegister), ({ params, client }) => {
          try {
            this.capabilityRegistry.register(params.manifest, this.clients.link(client), this.clients.keyOf(client))
          } catch (error) {
            if (error instanceof CapabilityConflictError) throw RequestError.invalidParams({ reason: error.reason })
            throw error
          }
          this.capabilities.registered(params.manifest.id)
          return this.capabilitiesSnapshot()
        })
        .onRequest(...spec(M.capabilitiesUnregister), ({ params, client }) => {
          this.capabilityRegistry.unregister(params.id, this.clients.keyOf(client))
          return this.capabilitiesSnapshot()
        })
        .onRequest(...spec(M.capabilitiesList), () => this.capabilitiesSnapshot())
        .onRequest(methods.agent.authenticate, () => ({}))
        .onRequest(
          ...spec(M.projectsList),
          () => this.projects.list(),
        )
        .onRequest(
          ...spec(M.projectsCreate),
          ({ params }) => projectRequest(() => this.projects.create(params)),
        )
        .onRequest(
          ...spec(M.projectsUpdate),
          ({ params }) => projectRequest(() => this.projects.update(params)),
        )
        .onRequest(
          ...spec(M.projectsMove),
          ({ params }) => projectRequest(() => this.projects.move(params)),
        )
        .onRequest(
          ...spec(M.projectsRemove),
          ({ params }) => projectRequest(() => this.projects.remove(params.id)),
        )
        .onRequest(methods.agent.session.new, async ({ params, client }) => this.sessions.newSession(params.cwd, params._meta ?? null, client))
        .onRequest(methods.agent.session.load, async ({ params, client }) => this.sessions.loadSession(params.sessionId, client))
        .onRequest(methods.agent.session.list, () => ({
          sessions: this.store.list().map((s) => ({
            sessionId: s.id,
            cwd: s.cwd,
            title: s.title ?? null,
            updatedAt: s.updatedAt,
            _meta: { status: s.status, createdAt: s.createdAt, ...(s.projectId ? { projectId: s.projectId } : {}), ...(s.isDefaultWorkspace ? { isDefaultWorkspace: true } : {}), ...(s.titleSource ? { titleSource: s.titleSource } : {}), ...(s.pinned ? { pinned: true } : {}), ...(s.archivedAt ? { archivedAt: s.archivedAt } : {}), ...(s.parent ? { parent: s.parent } : {}), ...(s.agent ? { agent: s.agent } : {}), ...(s.capabilities ? { capabilities: s.capabilities } : {}) },
          })),
        }))
        .onRequest(methods.agent.session.delete, async ({ params }) => {
          // 是否连工作区一起删是 MonkeyAI 的扩展，放在 _meta 里；省略按保留
          await this.deleteSession(params.sessionId, { deleteWorkspace: params._meta?.deleteWorkspace === true })
          return {}
        })
        // 批量删除：一个会话失败不影响其余；成功与失败分别汇报，客户端只移除成功的。
        .onRequest(
          ...spec(M.sessionsDelete),
          async ({ params }) => {
            const result: SessionsDeleteResult = { deleted: [], failed: [] }
            const pending = [...params.sessionIds]
            const worker = async () => {
              for (let id = pending.shift(); id !== undefined; id = pending.shift()) {
                try {
                  await this.deleteSession(id, { deleteWorkspace: params.deleteWorkspace === true })
                  result.deleted.push(id)
                } catch (error) {
                  result.failed.push({ sessionId: id, reason: (error as Error).message })
                }
              }
            }
            await Promise.all(Array.from({ length: Math.min(DELETE_CONCURRENCY, pending.length) }, worker))
            return result
          },
        )
        .onRequest(methods.agent.session.close, async ({ params }) => {
          await this.sessions.closeSession(params.sessionId)
          return {}
        })
        .onRequest(methods.agent.session.setMode, async ({ params, client }) => {
          await this.sessions.setMode(params.sessionId, params.modeId, client)
          return {}
        })
        .onRequest(methods.agent.session.prompt, async ({ params, client }) => this.sessions.prompt(params.sessionId, params.prompt, client))
        .onNotification(methods.agent.session.cancel, async ({ params }) => this.sessions.cancel(params.sessionId))
        .onRequest(...spec(M.sessionQueue), ({ params, client }) => this.sessions.queue(params, client))
        // 文件位置游标；只读取需要的 replay 页，不装载整个会话。
        .onRequest(
          ...spec(M.sessionMessages),
          async ({ params, client }) => {
            // 需要重建投影的大会话先在后台分块重建，不让同步加载卡住整个运行时
            await this.store.prepare(params.sessionId)
            if (!this.store.get(params.sessionId)) throw RequestError.resourceNotFound(params.sessionId)
            if (params.direction !== undefined && params.direction !== 'older' && params.direction !== 'newer') throw RequestError.invalidParams({ reason: 'invalid_direction' })
            // 打开会话的客户端接收后续更新，并接手等待中的审批
            this.sessions.touch(params.sessionId, client)
            return this.sessions.page(params.sessionId, { limit: params.limit, cursor: params.cursor, direction: params.direction })
          },
        )
        // 整个会话的用户轮次，每一轮自带定位到那一轮的历史游标
        .onRequest(...spec(M.sessionOutline), async ({ params }) => {
          await this.store.prepare(params.sessionId)
          if (!this.store.get(params.sessionId)) throw RequestError.resourceNotFound(params.sessionId)
          return this.store.outline(params.sessionId)
        })
        // 工具输出全文；分页与实时更新里只有头部
        .onRequest(...spec(M.sessionToolOutput), ({ params }) => this.sessions.toolOutput(params.sessionId, params.toolCallId))
        .onRequest(
          ...spec(M.sessionFilesPreview),
          ({ params }) => previewSessionFile(this.store, params.sessionId, params.path, params.toolCallId, params.messageId),
        )
        .onRequest(
          ...spec(M.workspaceList),
          ({ params }) => listWorkspace(this.store, params.sessionId, params.path, params.offset),
        )
        .onRequest(
          ...spec(M.workspaceRead),
          ({ params }) => readWorkspaceFile(this.store, params.sessionId, params.path),
        )
        .onRequest(
          ...spec(M.workspaceChanges),
          ({ params }) => workspaceChanges(this.store, params.sessionId),
        )
        .onRequest(
          ...spec(M.workspaceDiff),
          ({ params }) => workspaceDiff(this.store, params.sessionId, params.path),
        )
        .onRequest(...spec(M.workspaceLink), ({ params }) => {
          if (!this.store.get(params.sessionId)) throw RequestError.resourceNotFound(params.sessionId)
          const files = this.requireFiles()
          try { return { url: files.base + files.service.link(params.sessionId, params.path, params.ttl) } }
          catch (error) { throw RequestError.invalidParams({ reason: (error as Error).message }) }
        })
        .onRequest(...spec(M.workspacePublish), ({ params }) => {
          if (!this.store.get(params.sessionId)) throw RequestError.resourceNotFound(params.sessionId)
          const files = this.requireFiles()
          try { return { url: files.base + files.service.publish(params.sessionId, params.path, params.content) } }
          catch (error) { throw RequestError.invalidParams({ reason: (error as Error).message }) }
        })
        .onRequest(...spec(M.sessionWorkspace), ({ params }) => {
          const stored = this.store.get(params.sessionId)
          if (!stored) throw RequestError.resourceNotFound(params.sessionId)
          if (!isAbsolute(stored.cwd) || !folderAvailable(stored.cwd)) throw RequestError.invalidParams({ reason: 'invalid_workspace' })
          return { cwd: stored.cwd }
        })
        // 输入框 @ 引用文件的候选；首页还没有会话，只能给选好的文件夹，校验与 session/new 的 cwd 一致
        .onRequest(
          ...spec(M.workspaceSearch),
          ({ params }) => {
            if (params.sessionId !== undefined && !this.store.get(params.sessionId)) throw RequestError.resourceNotFound(params.sessionId)
            if (params.cwd !== undefined && !(isAbsolute(params.cwd) && folderAvailable(params.cwd))) throw RequestError.invalidParams({ reason: 'invalid_cwd' })
            return searchWorkspace(this.store, params)
          },
        )
        // 手动命名优先于引擎后续自动生成的标题；传空标题则恢复最近一次自动标题。
        .onRequest(
          ...spec(M.sessionRename),
          ({ params }) => {
            const stored = this.store.get(params.sessionId)
            if (!stored) throw RequestError.resourceNotFound(params.sessionId)
            const manual = String(params.title ?? '')
              .trim()
              .slice(0, 120)
            const generated = manual ? undefined : this.store.generatedTitle(stored.id)
            const title = manual || generated?.title || ''
            const titleSource = manual ? ('user' as const) : generated?.titleSource
            const eventSeq = this.store.setState(stored.id, { title, titleSource })
            this.broadcast(M.sessionState.name, { sessionId: stored.id, state: { title, titleSource }, finish: false, eventSeq })
            return { title, titleSource }
          },
        )
        // 置顶与归档只改本机 meta：取消时去掉键，通知里用 false / null 表示；归档同时取消置顶。
        .onRequest(
          ...spec(M.sessionFlags),
          ({ params }) => {
            const stored = this.store.get(params.sessionId)
            if (!stored) throw RequestError.resourceNotFound(params.sessionId)
            const patch: Partial<SessionInfo> = {}
            const state: Partial<SessionInfo> = {}
            if (params.pinned !== undefined) {
              patch.pinned = params.pinned ? true : undefined
              state.pinned = params.pinned
            }
            if (params.archived !== undefined) {
              const archivedAt = params.archived ? (stored.archivedAt ?? new Date().toISOString()) : undefined
              patch.archivedAt = archivedAt
              state.archivedAt = archivedAt ?? null
              if (params.archived) {
                patch.pinned = undefined
                state.pinned = false
              }
            }
            const eventSeq = this.store.setState(stored.id, patch)
            this.broadcast(M.sessionState.name, { sessionId: stored.id, state, finish: false, eventSeq })
            return { pinned: Boolean(stored.pinned), archivedAt: stored.archivedAt ?? null }
          },
        )
        // 后台命令的实时输出与停止；子代理用标准 session/cancel
        .onRequest(...spec(M.sessionTask), ({ params }) => this.sessions.task(params))
        .onRequest(
          ...spec(M.sessionResources),
          ({ params }) => this.sessions.resourceState(params.sessionId),
        )
        .onRequest(
          ...spec(M.sessionResourcesSet),
          ({ params }) => this.sessions.changeResources(params.sessionId, params.change),
        )
        .onRequest(
          ...spec(M.sessionDesignAction),
          ({ params }) => this.sessions.designAction(params.sessionId, params.action),
        )
        .onRequest(
          ...spec(M.sessionDesignStyleDecision),
          ({ params }) => this.sessions.designStyleDecision(params.sessionId, params.decision, params.styleRef),
        )
        .onRequest(
          ...spec(M.designCatalog),
          ({ params }) => this.designCatalog(params),
        )
        .onRequest(
          ...spec(M.designCatalogDetail),
          ({ params }) => this.designCatalogDetail(params),
        )
        .onRequest(
          ...spec(M.designCanvasImportImage),
          async ({ params }) => {
            const result = await this.designCanvas.importImage(params.sessionId, params)
            this.broadcast(M.designCanvasChanged.name, { sessionId: params.sessionId, canvasId: result.document.id, operation: result.operation, document: result.document })
            return { document: result.document, nodeIds: [result.node.id] }
          },
        )
        .onRequest(
          ...spec(M.designCanvasGet),
          ({ params }) => this.designCanvas.get(params.sessionId),
        )
        .onRequest(
          ...spec(M.designCanvasApply),
          async ({ params }) => {
            const result = await this.designCanvas.apply(params.sessionId, params.operation)
            this.broadcast(M.designCanvasChanged.name, { sessionId: params.sessionId, canvasId: result.document.id, operation: result.operation, document: result.document })
            return { document: result.document }
          },
        )
        .onRequest(
          ...spec(M.designCanvasHtmlUpdate),
          async ({ params }) => {
            const result = await this.designCanvas.updateHtml(params.sessionId, params.nodeId, params.content)
            this.broadcast(M.designCanvasChanged.name, { sessionId: params.sessionId, canvasId: result.document.id, operation: result.operation, document: result.document })
            return { document: result.document }
          },
        )
        .onRequest(
          ...spec(M.designCanvasHtmlImageMedia),
          async ({ params }) => {
            const sourcePath = await this.designCanvas.htmlImageTarget(params.sessionId, params.nodeId, params.assetPath)
            const generated = params.action === 'remove_background'
              ? await this.mediaService.removeBackground(params.sessionId, { source_path: sourcePath })
              : params.action === 'repair'
                ? await this.mediaService.repair(params.sessionId, { source_path: sourcePath })
                : await this.mediaService.upscale(params.sessionId, { source_path: sourcePath, scale: 2 })
            const result = await this.designCanvas.replaceHtmlImage(params.sessionId, params.nodeId, params.assetPath, generated.source_path)
            this.broadcast(M.designCanvasChanged.name, { sessionId: params.sessionId, canvasId: result.document.id, operation: result.operation, document: result.document })
            return { document: result.document }
          },
        )
        .onRequest(
          ...spec(M.designCanvasMedia),
          async ({ params }) => {
            if (params.action === 'crop') {
              const result = await this.designCanvas.cropImage(params.sessionId, params.nodeId, { crop: params.crop, mask: params.mask })
              this.broadcast(M.designCanvasChanged.name, { sessionId: params.sessionId, canvasId: result.document.id, operation: result.operation, document: result.document })
              return { document: result.document, nodeIds: [result.node.id] }
            }
            if (params.action === 'grid_slice') {
              const result = await this.designCanvas.sliceImage(params.sessionId, params.nodeId, params.columns, params.rows)
              this.broadcast(M.designCanvasChanged.name, { sessionId: params.sessionId, canvasId: result.document.id, operation: result.operation, document: result.document })
              return { document: result.document, nodeIds: result.nodes.map(node => node.id) }
            }
            if (params.action === 'erase') {
              const target = await this.designCanvas.imageTarget(params.sessionId, params.nodeId, true)
              const generated = await this.mediaService.eraseRegion(params.sessionId, { source_path: target.sourcePath, points: params.points ?? [], radius: params.radius ?? 0 })
              const created = await this.designCanvas.createImage(params.sessionId, { sourcePath: generated.source_path, replaceNodeId: params.replaceNodeId ?? params.nodeId, title: `${target.node.title ?? '图片'} · 智能消除`, x: target.node.x, y: target.node.y, width: target.node.width, height: target.node.height })
              this.broadcast(M.designCanvasChanged.name, { sessionId: params.sessionId, canvasId: created.document.id, operation: created.operation, document: created.document })
              return { document: created.document, nodeIds: [created.node.id] }
            }
            if (params.replaceNodeId && params.replaceNodeId !== params.nodeId) throw RequestError.invalidParams({ reason: 'invalid_canvas_layer_target' })
            const target = await this.designCanvas.imageTarget(params.sessionId, params.nodeId, true)
            if (params.action === 'extract_layers') {
              if (params.replaceNodeId && params.replaceNodeId !== params.nodeId) throw RequestError.invalidParams({ reason: 'invalid_canvas_layer_target' })
              const progress = (value: { stage: 'identifying' | 'generating'; current?: number; total?: number }) => this.broadcast(M.designCanvasMediaProgress.name, { sessionId: params.sessionId, nodeId: params.nodeId, ...value })
              if (!params.layers) {
                await this.sessions.runCanvasLayerAgent(params.sessionId, { sourcePath: target.sourcePath, replaceNodeId: params.nodeId, x: target.node.x, y: target.node.y, width: target.node.width, height: target.node.height }, progress)
                const completed = await this.designCanvas.get(params.sessionId)
                const layerNodes = completed.document.nodes.filter(node => node.type === 'image' && node.layerGroupId === params.nodeId)
                if (!layerNodes.length) throw RequestError.invalidParams({ reason: 'media_layer_extraction_failed' })
                return { document: completed.document, nodeIds: layerNodes.map(node => node.id) }
              }
              const extracted = await this.mediaService.extractLayers(params.sessionId, { source_path: target.sourcePath, layers: params.layers }, progress)
              const layers = extracted.layers.flatMap(layer => 'source_path' in layer && typeof layer.source_path === 'string' ? [{ sourcePath: layer.source_path, title: layer.name, kind: layer.kind }] : [])
              if (!layers.length) throw RequestError.invalidParams({ reason: 'media_layer_extraction_failed' })
              this.broadcast(M.designCanvasMediaProgress.name, { sessionId: params.sessionId, nodeId: params.nodeId, stage: 'compositing' })
              const created = await this.designCanvas.createLayerGroup(params.sessionId, { layers, replaceNodeId: params.replaceNodeId, x: target.node.x, y: target.node.y, width: target.node.width, height: target.node.height })
              this.broadcast(M.designCanvasChanged.name, { sessionId: params.sessionId, canvasId: created.document.id, operation: created.operation, document: created.document })
              return { document: created.document, nodeIds: created.nodes.map(node => node.id) }
            }
            const generated = params.action === 'remove_background'
              ? await this.mediaService.removeBackground(params.sessionId, { source_path: target.sourcePath, ...(params.prompt ? { prompt: params.prompt } : {}) })
              : params.action === 'repair'
                ? await this.mediaService.repair(params.sessionId, { source_path: target.sourcePath, ...(params.prompt ? { prompt: params.prompt } : {}) })
                : await this.mediaService.upscale(params.sessionId, { source_path: target.sourcePath, scale: 2, ...(params.prompt ? { prompt: params.prompt } : {}) })
            const actionTitle = params.action === 'remove_background' ? '抠图' : params.action === 'repair' ? '修复' : '高清'
            const created = await this.designCanvas.createImage(params.sessionId, { sourcePath: generated.source_path, replaceNodeId: params.replaceNodeId, title: `${target.node.title ?? '图片'} · ${actionTitle}`, x: target.node.x + 24, y: target.node.y + 24, width: target.node.width, height: target.node.height })
            this.broadcast(M.designCanvasChanged.name, { sessionId: params.sessionId, canvasId: created.document.id, operation: created.operation, document: created.document })
            return { document: created.document, nodeIds: [created.node.id] }
          },
        )
        .onRequest(
          ...spec(M.designCanvasSelectionSet),
          async ({ params }) => ({ selection: await this.designCanvas.setSelection(params.sessionId, { nodeIds: params.nodeIds, ...(params.focusedNodeId ? { focusedNodeId: params.focusedNodeId } : {}) }) }),
        )
        .onRequest(
          ...spec(M.designCanvasPreviewResolve),
          ({ params }) => this.designPreview.resolve(params),
        )
        .onRequest(
          ...spec(M.resourcesPreferencesSet),
          async ({ params }) => {
            const previous = this.local.resourcePreferences()
            this.local.setResourcePreferences(params)
            for (const [id, controller] of this.defaultSkillPreparations) if (!params.enabled[id]) { controller.abort(); this.defaultSkillPreparations.delete(id) }
            for (const [id, enabled] of Object.entries(params.enabled)) {
              if (!enabled || previous.enabled[id] === true || !id.startsWith('skill/server/') || !this.resources) continue
              const controller = new AbortController()
              this.defaultSkillPreparations.set(id, controller)
              void this.resources.ensureSkill(id.slice('skill/server/'.length), controller.signal, 0).then(() => {
                if (controller.signal.aborted || this.closing) return
                this.sessions.resources.refreshCatalogs()
                this.broadcast(M.configChanged.name, {})
              }).catch(error => { if (!controller.signal.aborted) this.log(String(error)) }).finally(() => {
                if (this.defaultSkillPreparations.get(id) === controller) this.defaultSkillPreparations.delete(id)
              })
            }
            this.broadcast(M.configChanged.name, {})
            return this.configView()
          },
        )
        .onRequest(
          ...spec(M.configDisplaySet),
          async ({ params }) => {
            this.local.setDisplayPreferences(params)
            // 纯展示开关，不下发给引擎；只让会话侧下次读到新值
            this.sessions.refreshDisplayPreferences()
            this.broadcast(M.configChanged.name, {})
            return this.configView()
          },
        )
        .onRequest(
          ...spec(M.runtimeStatus),
          () => ({
            serverUrl: this.configSync?.serverUrl,
            engine: this.engine.info,
            engineBin: (this.engine as { bin?: string }).bin ?? null,
            engineDir: config.engineDirOf(this.profileDir),
            profileDir: this.profileDir,
            sessions: this.sessions.status(),
          }),
        )
        // 设置页：模型操作走服务端，其余本机配置由 LocalConfig 保存。
        .onRequest(...spec(M.billingAccount), ({ params }) => this.billing?.overview(params.refresh) ?? { data: null, error: 'unsupported' as const })
        .onRequest(...spec(M.billingEntries), ({ params }) => this.billing?.entries(params) ?? { data: null, error: 'unsupported' as const })
        .onRequest(...spec(M.feedbackSubmit), ({ params }) => this.feedback?.submit(params) ?? { data: null, error: 'unsupported' as const })
        .onRequest(
          ...spec(M.configGet),
          () => this.configView(),
        )
        // 只记住下次选择模型的初始深度，不修改已有会话。
        .onRequest(
          ...spec(M.preferencesModelThinkingSet),
          ({ params }) => {
            const model = this.models.chatModels().find((model) => model.id === params.model)
            if (!model) throw RequestError.resourceNotFound(params.model)
            const thinking = validateThinking(model.protocol, params.thinking, model.model, this.configSync?.gateway()?.base_url)
            this.local.rememberThinking(model.id, thinking)
            return { model: model.id, thinking }
          },
        )
        // 输入框草稿：客户端连上时读一次，之后打字时按防抖写回。只落本机 profile，不上传。
        .onRequest(...spec(M.drafts), () => this.local.drafts())
        .onRequest(
          ...spec(M.draftSet),
          ({ params }) => {
            const target = params.target as Partial<{ sessionId: string; newSession: string }>
            if (typeof target?.sessionId === 'string') {
              if (!this.store.get(target.sessionId)) throw RequestError.resourceNotFound(target.sessionId)
              return this.local.setDraft({ sessionId: target.sessionId }, params.draft)
            }
            if (typeof target?.newSession !== 'string' || !target.newSession) throw RequestError.invalidParams('invalid_target')
            return this.local.setDraft({ newSession: target.newSession }, params.draft)
          },
        )
        // 给会话换模型：内联新配置，引擎不用重启。
        .onRequest(
          ...spec(M.sessionModelSet),
          ({ params, client }) => this.sessions.setModel(params.sessionId, params.model, Object.hasOwn(params, 'thinking') ? (params.thinking ?? null) : undefined, client),
        )
        .onRequest(
          ...spec(M.sessionThinkingSet),
          ({ params, client }) => this.sessions.setThinking(params.sessionId, Object.hasOwn(params, 'thinking'), params.thinking, client),
        )
        // 手动压缩上下文：会话空闲时才接受，压缩记录经 session/update 进入消息流。
        .onRequest(
          ...spec(M.sessionCompact),
          ({ params }) => this.sessions.compact(params.sessionId),
        )
        .onRequest(
          ...spec(M.configModelsGet),
          ({ params }) => this.requireCatalog().getModel(params.id),
        )
        .onRequest(
          ...spec(M.usersSearch),
          ({ params }) => this.requireCatalog().searchUsers(params.q, params.limit),
        )
        .onRequest(
          ...spec(M.configModelsRecipients),
          ({ params }) => this.requireCatalog().getModelRecipients(params.id),
        )
        .onRequest(
          ...spec(M.configModelsShare),
          async ({ params }) => {
            await this.requireCatalog().shareModel(params.id, params.user_ids)
            return this.configView()
          },
        )
        .onRequest(
          ...spec(M.configModelsUnshare),
          async ({ params }) => {
            await this.requireCatalog().revokeModelShare(params.id, params.user_ids)
            return this.configView()
          },
        )
        .onRequest(
          ...spec(M.configModelsSave),
          async ({ params }) => {
            await this.requireCatalog().saveModel(params.id ?? null, params.input)
            return this.configView()
          },
        )
        // 新增模型前替前端向服务商拉型号列表：不依赖服务端目录，服务端同步失败时也能用
        .onRequest(
          ...spec(M.configModelsDiscover),
          async ({ params }) => {
            try {
              return { models: await discoverModels(params) }
            } catch (error) {
              // 输入不合法按参数错误报；服务商那边的失败带原因码供界面翻译，正文里只有脱敏地址与状态码
              if (error instanceof InvalidParams) throw RequestError.invalidParams({ reason: error.reason })
              if (error instanceof DiscoveryError) throw RequestError.internalError({ reason: error.reason, status: error.status, details: error.message })
              throw error
            }
          },
        )
        // 试调用同样直连服务商；调不通是正常结果，随 ok:false 带分类原因返回，不作为请求错误
        .onRequest(
          ...spec(M.configModelsTest),
          async ({ params }) => {
            try {
              // 已保存的模型没有可用的上游密钥，按真实调用路径经网关测
              const target = 'id' in params ? this.models.gatewayTarget(params.id) : params
              if (!target) throw RequestError.invalidParams({ reason: 'model_unavailable' })
              return await testModelRequest(target)
            } catch (error) {
              if (error instanceof InvalidParams) throw RequestError.invalidParams({ reason: error.reason })
              throw error
            }
          },
        )
        .onRequest(
          ...spec(M.configModelsCreateMany),
          async ({ params }) => ({ results: await this.requireCatalog().createModels(params.inputs), config: await this.configView() }),
        )
        .onRequest(
          ...spec(M.configModelsDelete),
          async ({ params }) => {
            await this.requireCatalog().deleteModel(params.id)
            if (this.local.defaultModel() === params.id) this.local.setDefaultModel(null)
            return this.configView()
          },
        )
        .onRequest(
          ...spec(M.configModelsDefault),
          ({ params }) => {
            if (!this.models.chatModels().some((m) => m.id === params.id)) throw RequestError.invalidParams({ reason: 'unknown_model' })
            this.local.setDefaultModel(params.id)
            return this.configView()
          },
        )
        .onRequest(
          ...spec(M.configSync),
          async () => {
            await this.requireCatalog().refresh()
            this.sessions.resources.refreshCatalogs()
            void this.sessions.resources.apply().catch(error => this.log(String(error)))
            return this.configView()
          },
        )
        .onRequest(
          ...spec(M.resourcesGet),
          ({ params }) => this.requireCatalog().resourceClient.get(params.kind, params.id),
        )
        .onRequest(
          ...spec(M.resourcesExpertsDetails),
          ({ params }) => this.requireCatalog().resourceClient.expertDetails(params.id),
        )
        .onRequest(
          ...spec(M.resourcesSave),
          ({ params }) => this.resourceMutation((client) => client.save(params.kind, params.input, params.id, params.etag), params.kind),
        )
        .onRequest(
          ...spec(M.resourcesDelete),
          ({ params }) => this.resourceMutation((client) => client.delete(params.kind, params.id, params.etag), params.kind),
        )
        .onRequest(
          ...spec(M.resourcesSkillsContent),
          ({ params }) => {
            if (!this.resources) throw new Error('skill_content_unavailable')
            return this.resources.skillContent(params.id)
          },
        )
        .onRequest(...spec(M.resourcesSkillTags), () => {
          if (!this.resources) throw new Error('skill_tags_unavailable')
          return this.resources.skillTags()
        })
        .onRequest(...spec(M.resourcesSkillPrepare), async ({ params }) => {
          if (!this.resources) throw new Error('skill_unavailable')
          await this.resources.ensureSkill(params.id)
          this.sessions.resources.refreshCatalogs()
          this.broadcast(M.configChanged.name, {})
          return {}
        })
        .onRequest(...spec(M.resourcesSkillPackages), ({ params }) => {
          if (params.ids.length > 500) throw RequestError.invalidParams('Too many skill IDs')
          return this.resources?.skillStates(params.ids) ?? []
        })
        .onRequest(...spec(M.resourcesSkillRetry), ({ params }) => {
          if (!this.resources) throw new Error('skill_unavailable')
          void this.resources.retrySkill(params.id).then(() => {
            this.sessions.resources.refreshCatalogs()
            this.broadcast(M.configChanged.name, {})
          }).catch(error => this.log(String(error)))
          return {}
        })
        .onRequest(
          ...spec(M.resourcesSkillsManifest),
          ({ params }) => this.requireCatalog().resourceClient.skillManifest(params.id),
        )
        .onRequest(
          ...spec(M.resourcesSkillsDiscover),
          ({ params }) => inspectSkillImports(params.paths),
        )
        .onRequest(
          ...spec(M.resourcesSkillsImport),
          ({ params }) => this.resourceMutation((client) => client.importSkill(params.path, params.id, params.etag), 'skill'),
        )
        .onRequest(
          ...spec(M.resourcesSkillsCreate),
          ({ params }) => this.resourceMutation((client) => client.createSkill(params), 'skill'),
        )
        .onRequest(
          ...spec(M.resourcesRecipients),
          ({ params }) => (params.kind === 'model' ? this.requireCatalog().getModelRecipients(params.id) : this.requireCatalog().resourceClient.recipients(params.kind, params.id)),
        )
        .onRequest(
          ...spec(M.resourcesShare),
          async ({ params }) => {
            if (params.kind === 'model') {
              if (params.remove) await this.requireCatalog().revokeModelShare(params.id, params.user_ids)
              else await this.requireCatalog().shareModel(params.id, params.user_ids)
              return { config: await this.configView() }
            }
            const kind = params.kind
            return this.resourceMutation((client) => client.share(kind, params.id, params.user_ids, params.remove), kind)
          },
        )
        .onRequest(...spec(M.resourcesConnectorsCredentials),
          ({ params }) => this.requireCatalog().resourceClient.credentials(params.id))
        .onRequest(...spec(M.resourcesConnectorsCredentialsGet),
          ({ params }) => this.requireCatalog().resourceClient.credential(params.id, params.credentialId))
        .onRequest(...spec(M.resourcesConnectorsCredentialsCreate),
          ({ params }) => this.resourceMutation(client => client.createCredential(params.id, params.input)))
        .onRequest(...spec(M.resourcesConnectorsCredentialsUpdate),
          ({ params }) => this.resourceMutation(client => client.updateCredential(params.id, params.credentialId, params.input, params.etag)))
        .onRequest(...spec(M.resourcesConnectorsCredentialsRevoke),
          ({ params }) => this.resourceMutation(client => client.revokeCredential(params.id, params.credentialId, params.etag)))
        .onRequest(...spec(M.resourcesConnectorsTest),
          ({ params }) => this.resourceMutation(client => client.testConnector(params.id, params.credentialId)))
        .onRequest(...spec(M.resourcesConnectorsTools),
          ({ params }) => this.requireCatalog().resourceClient.tools(params.id, params.credentialId))
        .onRequest(...spec(M.resourcesConnectorsAuthorize),
          ({ params }) => this.requireCatalog().resourceClient.authorizeConnector(params.id, params.name, params.credentialId, params.etag))
        .onRequest(
          ...spec(M.resourcesConnectorsAuthorization),
          ({ params }) => this.requireCatalog().resourceClient.authorization(params.id),
        )
        .onRequest(
          ...spec(M.configMcpSet),
          async ({ params }) => {
            try {
              // 每条服务器的形状由 LocalConfig.setMcp 校验
              this.local.setMcp((params.servers ?? []) as McpServer[])
            } catch (error) {
              // 拒绝覆盖的原因要让界面看到，不能藏在 Internal error 信封里
              throw new RequestError(-32000, (error as Error).message)
            }
            await this.sessions.resources.apply()
            return this.configView()
          },
        )
        .onRequest(
          ...spec(M.configMcpTest),
          async ({ params }) => {
            // 配置不合法的原因要让界面看到；连不上不是错误，是测试结果
            try {
              return await this.testMcp(this.local.resolveMcp(params.server as McpServer))
            } catch (error) {
              throw new RequestError(-32000, (error as Error).message)
            }
          },
        )
        .onRequest(
          ...spec(M.configRulesSet),
          async ({ params }) => {
            this.local.setMyRules(String(params.content ?? ''))
            await this.sessions.resources.apply()
            return this.configView()
          },
        )
        .onRequest(
          ...spec(M.configWorkspaceSet),
          async ({ params }) => {
            const next = params.additional_directories ?? []
            const changed = JSON.stringify([...this.local.additionalDirectories()].sort()) !== JSON.stringify([...next].sort())
            this.local.setAdditionalDirectories(next)
            // 引擎只在启动时读取这组目录：已经在跑的引擎要重启才会看到新值，由界面提示用户
            return { ...(await this.configView()), requiresRestart: changed && Boolean(this.engine.info) }
          },
        )
        .onRequest(
          ...spec(M.configExpertsSet),
          async ({ params }) => {
            config.setExperts(
              this.profileDir,
              (params.experts ?? []) as Omit<config.Expert, 'source'>[],
              new Set([BUILTIN_DESIGN_EXPERT_ID, ...(this.resources?.serverExperts() ?? []).map(e => e.id)]),
            )
            await this.sessions.resources.apply()
            return this.configView()
          },
        )
        .onRequest(
          ...spec(M.configSkillsImport),
          async ({ params }) => {
            config.importSkill(this.profileDir, params.path)
            await this.sessions.resources.apply()
            return this.configView()
          },
        )
        .onRequest(
          ...spec(M.configSkillsRemove),
          async ({ params }) => {
            config.removeSkill(this.profileDir, params.name)
            await this.sessions.resources.apply()
            return this.configView()
          },
        )
        .onRequest(
          ...spec(M.runtimeRestart),
          async () => {
            await this.restartEngine()
            return {}
          },
        )
        .onRequest(
          ...spec(M.authLogout),
          async () => {
            await this.logout?.()
            return {}
          },
        )
    )
  }

  // ---------- 设置与资源目录 ----------

  private requireCatalog(): ConfigSync {
    if (!this.configSync) throw RequestError.invalidRequest('需要登录服务器后管理资源')
    return this.configSync
  }

  private async resourceMutation<T>(operation: (client: ResourceClient) => Promise<T>, kind: 'rule' | 'skill' | 'expert' | 'connector' = 'connector') {
    const catalog = this.requireCatalog()
    const result = await operation(catalog.resourceClient)
    const directory = ({ rule: 'rules', skill: 'skills', expert: 'experts', connector: 'connectors' } as const)[kind]
    await catalog.refreshAfterMutation(directory === 'experts' ? ['experts'] : [directory, 'experts'])
    this.sessions.resources.refreshCatalogs()
    void this.sessions.resources.apply().catch(error => this.log(String(error)))
    return { result, config: await this.configView() }
  }

  private missingExpertSkills(): Record<string, { id: string; name: string | null }[]> {
    const resources = this.resources
    if (!resources?.skillsConfirmed()) return {}
    return Object.fromEntries(config.getExperts(this.profileDir).flatMap(expert => {
      const missing = expert.skill_ids.filter(id => id.startsWith('skill/server/') && !resources.skillListed(id.slice('skill/server/'.length)))
        .map(id => ({ id, name: resources.skillName(id.slice('skill/server/'.length)) ?? this.library.expertSkillName(expert.id, id) ?? null }))
      return missing.length ? [[expert.id, missing]] : []
    }))
  }

  private async configView() {
    const prefs = this.local.resourcePreferences()
    const serverExpertIds = new Set((this.resources?.serverExperts() ?? []).map(e => e.id))
    const skillMetadata = new Map([
      ...(this.resources?.serverSkills() ?? []).map(s => [serverSkillId(s.id), { id: serverSkillId(s.id), name: s.command_name ?? s.name, description: s.description, invokable: s.invokable ?? false }] as const),
      ...this.library.skills.filter(s => !s.error).map(s => [s.id, { id: s.id, name: s.commandName ?? s.name, description: s.description, invokable: s.invokable ?? false }] as const),
    ])
    return {
      viewRevision: ++this.configViewRevision,
      skillPackages: this.resources?.packages.states() ?? [],
      resourceSyncStatus: this.resources?.status() ?? {},
      capabilities: this.capabilities.summary(),
      models: { default_model_id: this.models.defaultId() ?? '', all: this.models.list(), thinking: this.local.modelThinking(), status: this.configSync?.status() ?? null },
      // 遮蔽后的视图：headers/env 只给键名，值留在加密文件里
      mcp: this.local.mcpView().map(server => ({ ...server, scope: 'mine' as const, origin: 'local' as const })),
      mcpError: this.local.mcpError(),
      rules: this.local.myRules(),
      resourcePreferences: prefs,
      resourceSkills: this.library.skills.map(({ path, ...skill }) => skill),
      resourceRules: this.library.rules,
      rulesReady: !this.resources || this.resources.rulesReady(),
      expertSummaries: [
        ...this.library.experts.filter(e => !e.server && (e.enabled && !e.error || e.error === 'expert_skill_unavailable' && e.definition.skill_ids.every(id => skillMetadata.has(id)))).map(e => ({ id: e.id, name: e.definition.name, description: e.definition.description, skills: e.enabled ? e.skills : e.definition.skill_ids.map(id => skillMetadata.get(id)!), ruleIds: e.definition.rule_ids, connectors: e.definition.connectors, scope: e.scope, origin: e.origin, user: e.user, ownership_type: e.ownership_type })),
        ...(this.resources?.serverExperts() ?? []).filter(e => e.available).map(e => ({ id: e.id, name: e.name, description: e.description, skills: (e.manifest?.skills ?? []).map(s => ({ id: serverSkillId(s.id), name: s.command_name ?? s.name, description: s.description, invokable: s.invokable })), ruleIds: e.manifest?.rules.map(r => r.id), connectors: e.manifest?.connectors.map(c => ({ connector_id: c.id, required: c.required, tool_allowlist: c.tool_allowlist, tool_denylist: c.tool_denylist })), scope: e.scope, origin: e.origin, user: e.user, ownership_type: e.ownership_type })),
      ],
      server: {
        rules: this.resources?.serverRules() ?? [],
        skills: this.resources?.serverSkills().map(({ package_dir: _packageDir, ...r }) => ({ ...r, resourceId: serverSkillId(r.id), ready: this.resources!.skillPrepared(r.id) })) ?? [],
        experts: (this.resources?.serverExperts() ?? []).map(({ manifest, ...r }) => {
          const compiled = this.library.experts.find(e => e.id === r.id)
            return { ...r, available: r.available, issues: r.prepared && compiled?.error ? [...r.issues, compiled.error] : r.issues,
            prompt: manifest?.prompt ?? '', default_model_id: manifest?.default_model_id ?? '', skills: (manifest?.skills ?? []).map(s => s.name) }
        }),
        connectors: (this.resources?.connectors() ?? []).map(c => ({ ...c, runtimeName: connectorName(c.id) })),
      },
      workspace: { additional_directories: this.local.additionalDirectories(), last_workspace: this.local.lastWorkspace() },
      display: this.local.displayPreferences(),
      experts: [
        ...(this.resources?.serverExperts() ?? []).flatMap(e => {
          if (!e.available) return []
          const compiled = this.library.experts.find(c => c.id === e.id)
          return [{ ...(compiled?.definition ?? { id: e.id, name: e.name, description: e.description, prompt: '', default_model: '', builtin_tools: {}, skill_ids: [], rule_ids: [], connectors: [] }), ownership_type: e.ownership_type, user: e.user, shared_users: e.shared_users, source: 'server' as const }]
        }),
        ...this.library.experts.filter(e => e.id === BUILTIN_DESIGN_EXPERT_ID && e.enabled && !e.error).map(e => ({ ...e.definition, ownership_type: 'system' as const, source: 'builtin' as const, scope: 'team' as const, origin: 'local' as const })),
        ...config.getExperts(this.profileDir).filter(e => !serverExpertIds.has(e.id) && e.id !== BUILTIN_DESIGN_EXPERT_ID),
      ],
      expertIssues: Object.fromEntries(this.library.experts.filter(e => e.error).map(e => [e.id, e.error])),
      // 本机专家引用的技能已被确认删除（目录同步成功且不再列出）；目录没同步成功时不下结论
      expertMissingSkills: this.missingExpertSkills(),
      skills: config.getMySkills(this.profileDir),
      skillsDir: config.skillsDirOf(this.profileDir),
      engineDir: config.engineDirOf(this.profileDir),
    }
  }

  /** 删除一个会话：引擎收尾、删本机目录、让宿主释放原生资源，再通知所有客户端。目录删除幂等，不存在的会话也按已删除处理。普通对话的工作区默认保留，只在 deleteWorkspace 为真时一起删 */
  private async deleteSession(id: string, options: SessionDeleteOptions = {}): Promise<void> {
    // 子代理会话跟着父会话一起删
    for (const child of this.store.list().filter((s) => s.parent?.sessionId === id)) await this.deleteSession(child.id, options)
    const stored = this.store.get(id)
    await this.sessions.deleteSession(id)
    await this.capabilities.revoke(id, true, stored ? { id, cwd: stored.cwd, ...(stored.capabilities ? { capabilities: stored.capabilities } : {}) } : undefined)
    this.store.delete(id)
    this.files?.service.forget(id)
    this.library.forgetSession(id)
    this.local.forgetSessionDraft(id)
    if (stored) await this.removeDefaultWorkspace(stored, options.deleteWorkspace === true)
    this.onSessionDeleted?.(id)
    this.broadcast(M.sessionDeleted.name, { sessionId: id })
  }

  /**
   * 普通对话的工作区是 runtime 专为它建的 workspaces/chat-*：用户勾选后连里面的文件一起删；没勾时只收掉空目录（没产生过文件的对话不值得留一个空壳），
   * 里面有东西就原样保留。项目和文件夹是用户自己的目录，不动。只认这个位置和前缀，会话元信息不对也不会删到别处
   */
  private async removeDefaultWorkspace(stored: SessionInfo, withFiles: boolean): Promise<void> {
    if (!stored.isDefaultWorkspace || stored.parent || !stored.cwd) return
    const cwd = resolve(stored.cwd)
    if (dirname(cwd) !== resolve(this.profileDir, 'workspaces') || !basename(cwd).startsWith('chat-')) return
    if (this.store.list().some((s) => s.id !== stored.id && resolve(s.cwd) === cwd)) return
    const removal = withFiles
      ? rm(cwd, { recursive: true, force: true })
      : rmdir(cwd).catch((error: NodeJS.ErrnoException) => { if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(error.code ?? '')) throw error })
    await removal.catch((error) => this.log(`session ${stored.id}: workspace ${cwd} not removed: ${(error as Error).message}`))
  }

  /** 给所有连着的客户端发一条扩展通知 */
  private broadcast(method: string, params: unknown): void {
    this.clients.broadcast(method, params)
  }
}
