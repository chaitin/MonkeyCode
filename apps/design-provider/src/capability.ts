/**
 * [INPUT]: 依赖能力协议、设计会话、runtime 网关配置与宿主网络策略。
 * [OUTPUT]: 按宿主裁剪图片工具与预加载，发布设计图片状态通知并保留宿主图片错误信封； 组装独立于执行专家的任务画布及编码交接 profile，幂等恢复画布而不重建产物；组装共享的制作进度与媒体恢复协调器，提供设计能力及媒体依赖组装、制作计划缺省图片模型的会话绑定、按会话类型隔离的画布工具定义，媒体生成不依赖旧制作状态机，仅校验实际目标类型、锁定与忙碌状态，普通任务开放图片生成、图片编辑、视频能力只读查询与视频生成；已选设计资源准备失败时拒绝创建并透传原因；预览原始错误透传到调用方与日志；截图携带独立取消信号与显式通道选择。
 * [POS]: 设计进程组合根；PPT workflow 复用桌面导出并返回实际文件回执；普通媒体输入仅在无画布且无节点引用时跳过选区冻结，已有画布通过注入查询读取 runtime 已消费的引用；Agent 生图按会话追加当前视觉风格，界面媒体内容走独立有界二进制处理，凭据只在能力进程使用；身份变化同时清空资源身份与完整目录缓存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DESIGN_FEATURES_CHANGED, ImageCapabilityError, imageCapabilityResultFailure } from '@monkeyai/protocol'
import { IMAGE_CANVAS, IMAGE_MEDIA, IMAGE_UI, IMAGE_REMOTE_POLICY, imageToolHandler } from './image-profile.ts'
import { imageProcessing } from './media/image-processing.ts'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { RequestError } from '@agentclientprotocol/sdk'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startLoopbackMcp, statelessMcp, UiMcpEndpoint, type CapabilityProvider, type LoopbackMcp } from '@monkeyai/capability-kit'
import { CAPABILITY_SESSION_HEADER, DESIGN_AGENT_TOOL_ALLOWLIST, DESIGN_CANVAS_CHANGED, DESIGN_CANVAS_MCP_NAME, DESIGN_CANVAS_TOOLS, DESIGN_CAPABILITY_ID, DESIGN_JURY_CHANGED, DESIGN_MEDIA_MCP_NAME, DESIGN_UI_MCP_NAME, DESIGN_UI_TOOLS, runtimeCapabilityUrl, type CapabilityCreateResponse, type CapabilityManifest, type CapabilitySessionRequest, type RuntimeEndpoint } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { DesignCanvasService } from './canvas/service.ts'
import { exportWorkflowPptx } from './canvas/pptx-export.ts'
import { CanvasGenerationService } from './canvas/generation.ts'
import { canvasMediaUpload } from './canvas/media-upload.ts'
import { CanvasProductionService } from './canvas/production.ts'
import { CANVAS_TOOLS, CanvasTools, canvasToolsForDesignType } from './canvas/tools.ts'
import type { McpServerSummary } from './catalog/catalog.ts'
import type { RuntimeRequest } from './layers.ts'
import { MediaArtifactStore } from './media/artifacts.ts'
import { MediaService } from './media/media-service.ts'
import { MEDIA_MCP_TOOLS, MEDIA_TOOLS, mediaTools } from './media/tools.ts'
import { assertMediaTarget } from './media/production-guard.ts'
import type { ResolvedMediaModel, ResolvedVideoModel } from './media/types.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { capturePreview, type RenderHtml } from './preview/render.ts'
import { createPreviewTask, createPreviewTrace, type PreviewTrace } from '@monkeyai/capability-kit'
import { DesignSessions, type DesignPayload } from './sessions.ts'
import { designSelection, initializeDesignTask, withImageVisualStyle } from './task/task.ts'
import { prepareDesignTemplate } from './task/template.ts'
import { existingDesignWorkspace, rememberDesignWorkspace, ensureImplementationContext } from './task/expert-context.ts'
import { designCatalogSource } from './catalog/catalog.ts'
import type { DesignResourcesConfig, DesignSourceKind } from '@monkeyai/protocol'
import { createDesignResourceClient } from './catalog/transport.ts'
import { createBundledResources } from './catalog/bundled-resources.ts'
import type { DesignResourceClient } from './catalog/resource-client.ts'
import { readDesignDebugConfig, type DesignDebugConfig } from './config.ts'
import { uiTools, UI_TOOLS } from './ui.ts'
import { errorDetail } from './errors.ts'
import { designCommands } from './ui-commands.ts'
import { DESIGN_REMOTE_POLICY, DESIGN_WRITE_MCP_NAME } from '@monkeyai/protocol'
import type { ToolHandler } from '@monkeyai/capability-kit'

// 设计能力（docs/RUNTIME-ARCHITECTURE.md 第 6 节）：画布、媒体与设计目录。一个回环端口上挂三个 MCP 服务：
//   monkeyai-canvas、monkeyai-media 给引擎（无会话，按 X-MonkeyAI-Session-ID 区分会话），
//   monkeyai-design 给界面（经 runtime 的 /cap 转发，有会话，推画布改动与设计状态）。
// 新设计会话在 creating 阶段建画布、下载模板、写 DESIGN_TASK.md；之后画布状态都在工作区的 .monkeyai/design 里。

/** 拖入画布的图片可达 14 MB（data URL） */
const MAX_BODY_BYTES = 20 * 1024 * 1024

const ORDINARY_MEDIA_TOOLS = ['media_generate_image', 'media_get_image_model', 'media_edit_image', 'media_generate_video', 'media_get_video_model'] as const
export const BUILTIN_DESIGN_EXPERT_ID = 'monkeyai-design'
/** 引擎重启换凭据后，界面那条路（经 runtime 的 /cap）要等 runtime 收到新清单才换头；这段时间旧凭据照样认 */
const PREVIOUS_BEARER_GRACE_MS = 30_000
// 清单里报给引擎的工具名必须就是服务真的提供的：引擎建会话时逐个核对预加载的工具，少一个会话就建不起来
if (DESIGN_CANVAS_TOOLS.length !== CANVAS_TOOLS.length || DESIGN_CANVAS_TOOLS.some((name, index) => CANVAS_TOOLS[index]!.name !== name)) throw new Error('design canvas tools out of sync with the protocol list')
if (MEDIA_MCP_TOOLS.length !== MEDIA_TOOLS.length || MEDIA_MCP_TOOLS.some((name, index) => MEDIA_TOOLS[index]!.name !== name)) throw new Error('design media tools out of sync with their MCP list')

export interface DesignCapabilityOptions {
  imagesOnly?: boolean
  version: string
  /** 内置设计专家包的目录（packages/design-expert，打包后在 Resources/design-expert） */
  expertDir: string
  /** 经能力连接向 runtime 发请求 */
  request: RuntimeRequest
  /** runtime 的本机 HTTP 面；截图经它的 /cap 调渲染能力 */
  endpoint(): RuntimeEndpoint | null
  log(line: string): void
  /** 宿主网络策略：目录、预览与媒体请求共用；测试可替换 */
  fetch?: typeof globalThis.fetch
  /** 测试替身：设计资源客户端；缺省时经 ACP、本机桥接与 hub 直连组装 */
  resources?: DesignResourceClient
  /** 非生产调试：undefined 表示按宿主许可与环境变量自动读取，null 表示显式禁用 */
  debug?: DesignDebugConfig | null
  /** development 构建：记录设计资源失败与慢请求；false 时不创建包装 */
  development?: boolean
}

export class DesignCapability implements CapabilityProvider {
  private readonly canvasNames: readonly string[]
  private readonly mediaNames: readonly string[]
  private readonly uiNames: readonly string[]
  private readonly remotePolicy: typeof DESIGN_REMOTE_POLICY
  private readonly unsubscribeImageFeatures: () => void
  readonly id = DESIGN_CAPABILITY_ID
  private readonly options: DesignCapabilityOptions
  private bearer = randomBytes(32).toString('base64url')
  private previousBearer: { value: string; until: number } | null = null
  private server: LoopbackMcp | null = null
  readonly sessions: DesignSessions
  readonly canvas: DesignCanvasService
  readonly resources: DesignResourceClient
  /** 远程全部不可用时使用的内置资源；不参与远程请求 */
  readonly bundled: DesignResourceClient
  private readonly catalog: ReturnType<typeof designCatalogSource>
  private readonly debug: DesignDebugConfig | null
  private readonly media: MediaService
  private readonly canvasTools: CanvasTools
  private readonly ui: UiMcpEndpoint
  private readonly commands: ToolHandler
  private readonly renderSignals = new AsyncLocalStorage<AbortSignal>()
  private render: { key: string; client: Promise<Client> } | null = null

  constructor(options: DesignCapabilityOptions) {
    this.options = options
    this.canvasNames = options.imagesOnly ? IMAGE_CANVAS : DESIGN_CANVAS_TOOLS
    this.mediaNames = options.imagesOnly ? IMAGE_MEDIA : MEDIA_MCP_TOOLS
    this.uiNames = options.imagesOnly ? IMAGE_UI : DESIGN_UI_TOOLS
    this.remotePolicy = options.imagesOnly ? IMAGE_REMOTE_POLICY : DESIGN_REMOTE_POLICY
    this.sessions = new DesignSessions(sessionId => options.request(M.sessionWorkspace.name, { sessionId }))
    // 调试配置只影响 respub 直连；配置不合法时降级为未启用，不能让整个能力进程起不来。
    this.debug = options.debug === undefined ? this.readDebugConfig() : options.debug
    if (this.debug) options.log(`design respub debug mode: ${this.debug.baseUrl}`)
    this.resources = options.resources ?? createDesignResourceClient({
      request: options.request,
      endpoint: options.endpoint,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(this.debug ? { debug: this.debug } : {}),
      ...(options.development ? { development: true, log: (line: string) => options.log(`[design-fetch] ${line}`) } : {}),
      note: options.log,
    })
    this.bundled = createBundledResources()
    this.catalog = designCatalogSource(this.resources, () => this.preferredSource(), this.bundled)
    this.canvas = new DesignCanvasService(this.sessions, undefined, url => this.resources.isTrustedUrl(url), options.fetch, sessionId => this.sessions.inputSelection(sessionId))
    const artifacts = new MediaArtifactStore(this.sessions)
    this.media = new MediaService({
      resolveModel: async (sessionId, modelId) => {
        const model = await options.request<{ id: string; baseUrl: string; apiKey: string; model: string; imageConfig?: ResolvedMediaModel['config']; headers?: Record<string, string> } | null>(M.gatewayImageModel.name, { sessionId: this.sessions.owner(sessionId), modelId })
        return model ? { id: model.id, protocol: 'monkeyai_image', baseUrl: model.baseUrl, apiKey: model.apiKey, model: model.model, config: model.imageConfig, headers: model.headers } : null
      },
      resolveVideoModel: async (sessionId, modelId) => {
        if (options.imagesOnly) throw new Error('design_type_not_available')
        const model = await options.request<{ id: string; baseUrl: string; apiKey: string; model: string; videoConfig?: ResolvedVideoModel['config']; headers?: Record<string, string> } | null>(M.gatewayVideoModel.name, { sessionId: this.sessions.owner(sessionId), modelId })
        return model ? { id: model.id, protocol: 'monkeyai_video', baseUrl: model.baseUrl, apiKey: model.apiKey, model: model.model, config: model.videoConfig, headers: model.headers } : null
      },
      readSource: (sessionId, sourcePath, options) => artifacts.read(sessionId, sourcePath, options),
      saveArtifact: (sessionId, input) => artifacts.save(sessionId, input),
      log: options.log,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    })
    const notify = (method: string, params: Record<string, unknown>) => this.ui.notify(method, params)
    const changed = (sessionId: string, result: { operation: import('@monkeyai/protocol').CanvasOperation; document: import('@monkeyai/protocol').CanvasDocument }) => notify(DESIGN_CANVAS_CHANGED, { sessionId, canvasId: result.document.id, ...result })
    const generations = new CanvasGenerationService(this.canvas, this.media, this.sessions, changed, async (sessionId, prompt, kind) => {
      const result = await options.request<{ title?: string }>('_monkeyai/session/generate-title', { sessionId, prompt, ...(kind === 'image' ? {} : { contentOnly: true }) })
      return typeof result?.title === 'string' ? result.title : undefined
    })
    const production = new CanvasProductionService(this.canvas, generations, changed)
    this.canvasTools = new CanvasTools({
      service: this.canvas,
      production,
      // 分层 Agent 的一次性会话写的是主会话的画布，界面按主会话收改动
      session: headers => this.sessions.owner(sessionHeader(headers)),
      changed: (sessionId, operation, document) => {
        options.log(`canvas changed session_id=${sessionId} canvas_id=${document.id} operation=${operation.type} nodes=${document.nodes.length}`)
        notify(DESIGN_CANVAS_CHANGED, { sessionId, canvasId: document.id, operation, document })
      },
      capture: (sessionId, nodeId, includeNodeIds, compositeMode, signal, backend) => capturePreview({ signal, backend, log: options.log, canvas: this.canvas, sessions: this.sessions, render: input => this.renderHtml(input), sessionId, nodeId, ...(includeNodeIds ? { includeNodeIds } : {}), ...(compositeMode ? { compositeMode } : {}) }),
      juryChanged: (sessionId, result) => notify(DESIGN_JURY_CHANGED, { sessionId, nodeId: result.nodeId, round: result.round, composite: result.composite, mustFixCount: result.mustFixCount, passed: result.passed, reviewPath: result.reviewPath }),
      catalog: this.catalog,
      exportPptx: sessionId => exportWorkflowPptx(sessionId, this.canvas, this.sessions, request => this.callDesktop('export_pptx', request, 30 * 60_000)),
    })
    const call = uiTools({
      fonts: () => this.callDesktop('list_fonts', {}),
      exportPptx: async (sessionId, reuseExisting) => {
        const prepared = await this.canvas.preparePptxExport(sessionId)
        return this.callDesktop('export_pptx', { session_id: sessionId, manifestPath: prepared.manifestPath, outputPath: prepared.outputPath, reuseExisting }, 30 * 60_000)
      },
      renderSlide: async (sessionId, nodeId) => {
        const node = (await this.canvas.get(sessionId, true)).document.nodes.find(node => node.id === nodeId)
        if (!node || node.type !== 'html' || node.draft || !node.slideIndex) throw new Error('pptx_slide_not_committed')
        const result = await capturePreview({ canvas: this.canvas, sessions: this.sessions, render: input => this.renderHtml(input), sessionId, nodeId })
        if (!result.previewPath) throw new Error(result.failureReason ?? 'pptx_slide_render_failed')
        const context = await this.sessions.context(sessionId)
        notify(DESIGN_CANVAS_CHANGED, { sessionId, canvasId: result.document.id, document: result.document, operation: result.operation })
        return { path: context.payload.localDesignPath + '/' + result.previewPath, document: result.document }
      },
      canvas: this.canvas, production, generations, media: this.media, sessions: this.sessions, request: options.request, notify, mcpServers: () => this.mcpServers(), resolveStyleChoice: sessionId => this.canvasTools.resolveStyleChoice(sessionId), catalog: this.catalog, resources: this.resources, bundled: this.bundled, source: () => this.preferredSource() })
    const uiCall = options.imagesOnly ? imageToolHandler(IMAGE_UI, call) : call
    this.commands = designCommands(uiCall, this.canvas, notify)
    this.ui = new UiMcpEndpoint({
      name: DESIGN_UI_MCP_NAME,
      version: options.version,
      tools: UI_TOOLS.filter(tool => this.uiNames.includes(tool.name)),
      // 应答走 SSE：分层的进度通知随同一个请求送达
      json: false,
      call: uiCall,
    })
    this.unsubscribeImageFeatures = imageProcessing.subscribe(status => notify(DESIGN_FEATURES_CHANGED, { features: { imageProcessing: status } }))
  }

  private readDebugConfig(): DesignDebugConfig | null {
    try {
      return readDesignDebugConfig({ allowed: process.env.NODE_ENV !== 'production' })
    } catch (error) {
      this.options.log(`design respub debug mode ignored: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  private mediaHandler(call: ToolHandler): ToolHandler {
    return this.options.imagesOnly ? imageToolHandler(IMAGE_MEDIA, call) : call
  }

  async start(): Promise<void> {
    this.server ??= await startLoopbackMcp({
      name: 'design-provider',
      maxBodyBytes: MAX_BODY_BYTES,
      authenticate: token => sameToken(token, this.bearer) || (this.previousBearer !== null && Date.now() < this.previousBearer.until && sameToken(token, this.previousBearer.value)),
      binaryRoutes: { '/mcp/design': canvasMediaUpload(this.canvas) },
      routes: {
        '/mcp/canvas': async (req, res, body) => {
          const sessionId = req.headers[CAPABILITY_SESSION_HEADER.toLowerCase()]
          const designType = typeof sessionId === 'string' ? (await this.sessions.context(sessionId)).payload.designType : undefined
          await statelessMcp({ name: DESIGN_CANVAS_MCP_NAME, version: this.options.version, tools: canvasToolsForDesignType(designType).filter(tool => this.canvasNames.includes(tool.name)), call: this.options.imagesOnly ? imageToolHandler(IMAGE_CANVAS, this.canvasTools.handle) : this.canvasTools.handle })(req, res, body)
        },
        '/mcp/media': statelessMcp({
          name: DESIGN_MEDIA_MCP_NAME,
          version: this.options.version,
          tools: MEDIA_TOOLS.filter(tool => this.mediaNames.includes(tool.name)),
          call: this.mediaHandler(mediaTools({ media: this.media, session: sessionHeader, userPrompt: sessionId => this.userPrompt(sessionId), progress: sessionId => this.sessions.progress(sessionId), log: this.options.log,
            imagePrompt: async (sessionId, prompt) => {
              let context
              try { context = await this.sessions.context(sessionId) } catch (error) {
                if (error instanceof RequestError && (error.data as { reason?: string } | undefined)?.reason === 'not_a_design_session') return prompt
                throw error
              }
              return withImageVisualStyle(context, prompt)
            },
            canvasTarget: async (sessionId, nodeId, kind, work) => {
              const owner = this.sessions.owner(sessionId)
              const { document } = await this.canvas.get(owner)
              assertMediaTarget(document, nodeId, kind)
              return this.canvas.activity.run(owner, [nodeId], 'generating', work, owner === sessionId)
            },
          })),
        }),
        '/mcp/design': this.ui.route,
        '/mcp/design-write': statelessMcp({ name: DESIGN_WRITE_MCP_NAME, version: this.options.version, tools: UI_TOOLS.filter(tool => this.remotePolicy.tools[tool.name]?.mode === 'operation'), call: this.commands }),
      },
    })
  }

  async close(): Promise<void> {
    this.unsubscribeImageFeatures()
    await this.ui.close()
    await this.server?.close()
    this.server = null
    const render = this.render
    this.render = null
    await render?.client.then(client => client.close()).catch(() => {})
  }

  manifest(): CapabilityManifest | null {
    if (!this.server) return null
    const ordinary = ORDINARY_MEDIA_TOOLS.filter(name => this.mediaNames.includes(name))
    const headers = { Authorization: 'Bearer ' + this.bearer }
    return {
      schema_version: 1,
      kind: 'capability',
      id: DESIGN_CAPABILITY_ID,
      version: this.options.version,
      lifecycle: true,
      provides: {
        mcp: [
          { name: DESIGN_CANVAS_MCP_NAME, url: this.server.url('/mcp/canvas'), headers, agent: true, tools: [...this.canvasNames] },
          { name: DESIGN_MEDIA_MCP_NAME, url: this.server.url('/mcp/media'), headers, agent: true, tools: [...this.mediaNames] },
          { name: DESIGN_WRITE_MCP_NAME, url: this.server.url('/mcp/design-write'), headers, agent: false, tools: Object.keys(this.remotePolicy.tools).filter(name => this.remotePolicy.tools[name]!.mode === 'operation') },
          { name: DESIGN_UI_MCP_NAME, remote: this.remotePolicy, url: this.server.url('/mcp/design'), headers, agent: false, tools: [...this.uiNames] },
        ],
        experts: [{ id: BUILTIN_DESIGN_EXPERT_ID, path: this.options.expertDir }],
      },
      ...(this.options.imagesOnly ? {} : { requires: { capabilities: ['render'] } }),
      session: {
        profiles: {
          // 设计会话：设计专家、任务说明、画布与媒体工具全部预加载
          default: {
            expert: BUILTIN_DESIGN_EXPERT_ID,
            rules: [{ id: 'task', path: '${cwd}/${capability.localDesignPath}/DESIGN_TASK.md' }],
            mcp: { [DESIGN_CANVAS_MCP_NAME]: {}, [DESIGN_MEDIA_MCP_NAME]: {} },
            preload_tools: [...this.canvasNames.map(name => `mcp__${DESIGN_CANVAS_MCP_NAME}__${name}`), ...this.mediaNames.map(name => `mcp__${DESIGN_MEDIA_MCP_NAME}__${name}`)],
            // 设计会话收窄 OhMyDesign 连接器：只留简报相关的工具，会话由本机画布承载
            restrict_servers: [{ match: ['get_design_brief_schema', 'create_design_session'], whitelist: [...DESIGN_AGENT_TOOL_ALLOWLIST] }],
          },
          // 普通任务：提供通用生图、图片编辑、视频能力查询与视频生成，不加载设计专家、画布或设计任务规则
          media: {
            mcp: { [DESIGN_MEDIA_MCP_NAME]: { whitelist: [...ordinary] } },
            preload_tools: ordinary.map(name => `mcp__${DESIGN_MEDIA_MCP_NAME}__${name}`),
          },
          // 编码专家继承已有画布和产物上下文，不加载设计专家或设计流程。
          implementation: {
            rules: [{ id: 'implementation-context', path: '${cwd}/${capability.localDesignPath}/IMPLEMENTATION_CONTEXT.md' }],
            mcp: { [DESIGN_CANVAS_MCP_NAME]: { whitelist: ['canvas_get_document'] }, [DESIGN_MEDIA_MCP_NAME]: { whitelist: [...ordinary] } },
            preload_tools: [`mcp__${DESIGN_CANVAS_MCP_NAME}__canvas_get_document`, ...ordinary.map(name => `mcp__${DESIGN_MEDIA_MCP_NAME}__${name}`)],
          },
          // 自动分层的一次性会话：只能看图、分层、写回图层组。消除背景不走一次性会话，由媒体服务色键隔离后直接写回
          ...(this.options.imagesOnly ? {} : { 'layer-agent': {
            mcp: { [DESIGN_MEDIA_MCP_NAME]: { whitelist: ['media_extract_layers'] }, [DESIGN_CANVAS_MCP_NAME]: { whitelist: ['canvas_create_layer_group'] } },
            builtin_tools: { whitelist: ['Read'] },
            preload_tools: [`mcp__${DESIGN_MEDIA_MCP_NAME}__media_extract_layers`, `mcp__${DESIGN_CANVAS_MCP_NAME}__canvas_create_layer_group`],
          } }),
        },
      },
    }
  }

  async session(request: CapabilitySessionRequest): Promise<CapabilityCreateResponse> {
    if (request.phase === 'creating') return this.create(request)
    if (request.phase === 'input') {
      const selection = request.selection ?? { nodeIds: [] }
      // 普通媒体会话不建画布；已有画布或显式节点引用仍须冻结并校验。
      if (request.payload?.profile === 'media' && !request.payload.canvasId && selection.nodeIds.length === 0 && selection.focusedNodeId === undefined) return {}
      await this.canvas.setInputSelection(request.sessionId, selection)
      return {}
    }
    this.sessions.remember(request)
    if (request.phase !== 'released') ensureImplementationContext(request.cwd, (request.payload ?? {}) as DesignPayload)
    if (request.phase === 'released') {
      this.canvas.forget(request.sessionId)
      this.canvasTools.forget(request.sessionId)
    }
    return {}
  }

  /** 引擎重启：旧引擎拿着的凭据作废，宿主随后按新清单重新注册；界面经 /cap 的调用在清单换过来之前还用旧凭据，留一小段宽限 */
  reset(): void {
    this.previousBearer = { value: this.bearer, until: Date.now() + PREVIOUS_BEARER_GRACE_MS }
    this.bearer = randomBytes(32).toString('base64url')
  }

  /**
   * 账号或凭据切换：respub token、config 与目录快照都是按旧身份拿到的，必须整体作废。
   * 下一次取源会用新 token 重新探测；旧 token 在有效期内仍然可用，不清就会继续读到上一个账号的目录。
   */
  credentialsChanged(): void {
    this.resources.reset?.()
    this.catalog.reset?.()
    this.options.log('design resources: credentials changed, cached identity dropped')
  }

  /** 新设计会话：校验选择、下载模板、建画布并写任务说明；补回负载的画布身份 */
  private async create(request: CapabilitySessionRequest): Promise<CapabilityCreateResponse> {
    const payload = (request.payload ?? {}) as DesignPayload
    if (payload.profile && payload.profile !== 'default') return {}
    if (this.options.imagesOnly && payload.designType && payload.designType !== 'image') throw RequestError.invalidParams({ reason: 'design_type_not_available' })
    const existing = existingDesignWorkspace(request.cwd, request.sessionId, payload)
    if (existing) {
      ensureImplementationContext(request.cwd, existing)
      this.sessions.created(request.sessionId, request.cwd, existing, request.model.supportsImages)
      return { payload: existing as Record<string, unknown> }
    }
    const selection = designSelection(stripRouting(payload))
    if (!selection) throw RequestError.invalidParams({ reason: 'invalid_design_type' })
    const origin = await this.preferredSource()
    const activeResources = origin === 'bundled' ? this.bundled : this.resources
    const source: DesignSourceKind = origin === 'bundled' ? 'monkeyai' : origin
    let template: Awaited<ReturnType<typeof prepareDesignTemplate>>
    try {
      template = await prepareDesignTemplate(request.cwd, selection, activeResources, source)
    } catch (error) {
      throw RequestError.invalidParams({ reason: `所选模板「${selection.templateRef?.id}」准备失败，请重试或重新选择：${reasonOf(error)}` })
    }
    let state: Awaited<ReturnType<typeof initializeDesignTask>>
    try {
      state = await initializeDesignTask(request.cwd, request.sessionId, selection, undefined, template, activeResources, source, this.options.imagesOnly)
    } catch (error) {
      if (error instanceof RequestError) throw error
      // 工作区写不进去（权限、磁盘满）：是这个会话的问题，不是设计能力不在
      this.options.log(`design session ${request.sessionId} could not initialize its workspace: ${error instanceof Error ? error.message : String(error)}`)
      throw RequestError.invalidParams({ reason: 'design_workspace_init_failed' })
    }
    const added = { canvasId: state.canvasId!, localDesignPath: state.localDesignPath, ...(state.styleDecision ? { styleDecision: state.styleDecision } : {}) }
    rememberDesignWorkspace(request.cwd, request.sessionId, { ...payload, ...added })
    this.sessions.created(request.sessionId, request.cwd, { ...payload, ...added }, request.model.supportsImages)
    this.options.log(`design session ${request.sessionId} created canvas_id=${added.canvasId} design_type=${selection.designType}`)
    return { payload: added }
  }

  /** media_generate_user_prompt：当前轮的用户消息原文，只给 Logo 任务用 */
  private async userPrompt(sessionId: string): Promise<string> {
    const owner = this.sessions.owner(sessionId)
    const context = await this.sessions.context(owner)
    if (context.payload.initialArtifactType !== 'logo') throw new Error('user_logo_prompt_unavailable')
    const page = await this.options.request<{ messages: { role: string; parts: { type: string; text?: string }[] }[] }>(M.sessionMessages.name, { sessionId: owner, limit: 20 })
    const message = page.messages.filter(item => item.role === 'user').at(-1)
    const part = message?.parts.length === 1 ? message.parts[0] : undefined
    if (part?.type !== 'text' || !part.text || part.text.length > 20_000) throw new Error('user_logo_prompt_unavailable')
    return part.text
  }

  /**
   * respub 已配置则优先；拿不到 hub 凭据时用匿名公开目录；其次本地快照，都不可用时用内置资源。
   * debug 只覆盖 base 与本地签发 token，不跳过取源探测：base 配错时同样要降级，而不是整屏报错。
   */
  private async preferredSource(): Promise<'respub' | 'ohmyinspire' | 'monkeyai' | 'bundled'> {
    const available = await this.resources.available()
    if (available.respub) return 'respub'
    if (available.ohmyinspire) return 'ohmyinspire'
    if (available.monkeyai) return 'monkeyai'
    return 'bundled'
  }

  /** 设计目录要知道用户有没有接 OhMyInspire 的 MCP */
  private async mcpServers(): Promise<McpServerSummary[]> {
    const view = await this.options.request<{ mcp?: McpServerSummary[] }>(M.configGet.name, {})
    return view.mcp ?? []
  }

  /** 截图：经 runtime 的 /cap 调渲染能力 */
  private async renderHtml(input: Parameters<RenderHtml>[0]): Promise<string> {
    const task = createPreviewTask(60_000, input.signal)
    const baseTrace = createPreviewTrace(input.requestId, 'design-mcp', this.options.log)
    const trace: PreviewTrace = { ...baseTrace, step: (stage, run) => baseTrace.step(stage, () => task.run(run)) }
    const call = async () => {
      const client = await trace.step('client-ready', () => this.renderClient())
      trace.event('client-ready', 'metadata', { client_id: (client as Client & { previewClientId?: string }).previewClientId })
      const result = await trace.step('call-render-html', () => this.renderSignals.run(task.signal, () => client.callTool({ name: 'render_html', arguments: { request_id: input.requestId, session_id: input.sessionId, path: input.path, html: input.html, width: input.width, height: input.height, ...(input.backend ? { backend: input.backend } : {}) } }, undefined, { timeout: 60_000, signal: task.signal })))
      trace.event('render-response', 'received', { is_error: result.isError === true })
      if (result.isError) {
        const failure = imageCapabilityResultFailure(result)
        if (failure) throw new ImageCapabilityError(failure)
        throw new Error((result.content as { type: string; text?: string }[] | undefined)?.find(part => part.type === 'text')?.text || 'canvas_preview_failed')
      }
      const dataUrl = (result.structuredContent as { result?: { data_url?: unknown } } | undefined)?.result?.data_url
      if (typeof dataUrl !== 'string') throw new Error('canvas_preview_failed')
      return dataUrl
    }
    try {
      return await trace.step('render', async () => {
        try { return await call() }
        catch (error) {
          // 渲染能力或 runtime 重启过，MCP 会话失效：换个客户端再试一次（截图没有副作用）；别的错误照实报，不重复渲染
          task.check()
          if (!staleRenderClient(error)) throw this.previewFailure(error)
          trace.event('client-retry', 'stale')
          this.render = null
          try { return await call() }
          catch (again) { throw this.previewFailure(again) }
        }
      })
    } finally { task.close(); trace.close() }
  }

  /** 原始渲染错误同时交给调用方与日志，不用通用错误码覆盖真实原因。 */
  private previewFailure(error: unknown): Error {
    const message = errorDetail(error)
    if (!/^[a-z][a-z0-9_]*$/.test(message)) this.options.log(`canvas preview failed: ${message.replace(/[\r\n]+/g, ' ')}`)
    return error instanceof Error ? error : new Error(message)
  }

  /** 内部桌面工具只经本机 runtime；命令失败不自动重发。 */
  private async callDesktop(name: string, args: Record<string, unknown>, timeout = 60_000): Promise<unknown> {
    const result = await (await this.renderClient()).callTool({ name, arguments: args }, undefined, { timeout })
    if (result.isError) throw new Error((result.content as { type: string; text?: string }[] | undefined)?.find(part => part.type === 'text')?.text ?? 'capability_operation_failed')
    return (result.structuredContent as { result?: unknown } | undefined)?.result
  }

  private renderClient(): Promise<Client> {
    const endpoint = this.options.endpoint()
    if (!endpoint) return Promise.reject(new Error('runtime_unavailable'))
    const key = endpoint.httpBase + '\0' + endpoint.token
    if (this.render?.key === key) return this.render.client
    const client = (async () => {
      const value = new Client({ name: 'design-provider', version: this.options.version })
      const clientId = randomBytes(16).toString('hex')
      const trace = createPreviewTrace(clientId, 'design-connection', this.options.log)
      value.onclose = () => trace.event('connection', 'closed')
      value.onerror = () => trace.event('connection', 'error')
      try {
        await trace.step('connect', () => value.connect(new StreamableHTTPClientTransport(new URL(runtimeCapabilityUrl(endpoint, 'monkeyai-render')), {
          requestInit: { headers: { Authorization: `Bearer ${endpoint.token}`, 'X-MonkeyAI-Preview-Client-ID': clientId } },
          fetch: (url, init) => {
            const signal = this.renderSignals.getStore()
            return fetch(url, signal ? { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal } : init)
          },
        })))
      } finally { trace.close() }
      return Object.assign(value, { previewClientId: clientId })
    })()
    this.render = { key, client }
    client.catch(() => { if (this.render?.client === client) this.render = null })
    return client
  }
}

function sameToken(token: string, expected: string): boolean {
  const presented = Buffer.from(token), wanted = Buffer.from(expected)
  return presented.length === wanted.length && timingSafeEqual(presented, wanted)
}

/** MCP 会话没了（runtime 或渲染能力重启）或连不上：请求没被处理，换个客户端重发是安全的 */
function staleRenderClient(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  const message = error instanceof Error ? error.message : String(error)
  return code === 404 || /Session not found|Connection closed|fetch failed|ECONNREFUSED|runtime_unavailable/i.test(message)
}

function sessionHeader(headers: Record<string, unknown>): string {
  const value = headers[CAPABILITY_SESSION_HEADER.toLowerCase()]
  if (typeof value !== 'string' || !value) throw new Error('design_session_required')
  return value
}

/** 负载里路由用的字段不属于设计选择 */
function stripRouting(payload: DesignPayload): Record<string, unknown> {
  const { profile: _profile, canvasId: _canvasId, localDesignPath: _path, styleDecision: _decision, ...selection } = payload as Record<string, unknown>
  return selection
}

function reasonOf(error: unknown): string {
  const data = (error as { data?: { reason?: unknown } } | null)?.data?.reason
  if (typeof data === 'string') return data
  return error instanceof Error ? error.message : String(error)
}
