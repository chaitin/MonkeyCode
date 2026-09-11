import {
  PROTOCOL_VERSION,
  RequestError,
  agent,
  methods,
  type AgentApp,
  type AgentContext,
  type ContentBlock,
  type LoadSessionResponse,
  type NewSessionResponse,
  type PermissionOption,
  type RequestPermissionResponse,
  type PromptResponse,
  type SessionModeState,
  type SessionUpdate,
  type StopReason,
  type ToolKind,
} from '@agentclientprotocol/sdk'
import { fileURLToPath } from 'node:url'
import { mkdirSync, mkdtempSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Engine, EngineEvent, EnginePermissionRequest, EngineTurnStopped, PermissionMode, EngineAnswer, EngineQuestionRequest, EngineExchange } from './engines/types.ts'
import * as config from './engines/ohmyagent/config.ts'
import { EngineRpcError } from './engines/ohmyagent/rpc.ts'
import type { ConfigSync } from './sync/config-sync.ts'
import { connectorName, isCallableConnector, type ResourceSync } from './sync/resources.ts'
import type { ManagedResourceType, ResourceInputs, ShareableResourceType, UserModelInput, ModelThinking, ProjectInput } from '@monkeyai/protocol'
import type { ResourceClient } from './server/resource-client.ts'
import type { LocalConfig, McpServer } from './store/local-config.ts'
import { ModelRegistry, validateThinking } from './models.ts'
import { toolTitle, toolKind, toolLocations } from './engines/ohmyagent/tool-display.ts'
import { SessionStore, type StoredSession, type StoredToolCall, type RecordedEvent } from './store/sessions.ts'
import { ProjectStore } from './store/projects.ts'
import { previewSessionFile } from './store/file-preview.ts'
import { listWorkspace, readWorkspaceFile, workspaceChanges, workspaceDiff } from './store/workspace-files.ts'
import { attachmentMessage, stageAttachments } from './store/attachments.ts'
import { inspectSkillImports } from './store/skill-import.ts'

// MonkeyAI 运行时：对客户端讲 ACP，对内驱动 Engine。
// 原始引擎消息先落日志并生成展示投影；仅在客户端出口转换成 ACP。

const RUNTIME_VERSION = '0.1.0'

const MODES: SessionModeState['availableModes'] = [
  { id: 'auto', name: '自动', description: '普通操作自动放行，越界和危险操作询问' },
  { id: 'default', name: '逐项审批', description: '每个有副作用的操作都询问' },
  { id: 'plan', name: '只读', description: '只读分析，拒绝所有写操作' },
  { id: 'bypassPermissions', name: '免审批', description: '跳过所有检查，谨慎使用' },
]

const PERMISSION_OPTIONS: PermissionOption[] = [
  { optionId: 'allow', kind: 'allow_once', name: '允许一次' },
  { optionId: 'allow_always', kind: 'allow_always', name: '总是允许' },
  { optionId: 'reject', kind: 'reject_once', name: '拒绝' },
]

interface ActiveTurn {
  cx: AgentContext
  resolve: (r: PromptResponse) => void
  reject: (e: Error) => void
  preparing?: AbortController
}

interface LiveSession {
  stored: StoredSession
  streamed: string
  lastEvent: RecordedEvent | null
  /** 引擎里是否有活动实例（destroy 后为 false，resume 后为 true） */
  engineActive: boolean
  /** 调用偏好待应用；切换失败时保留，下一次 prompt 前重试。 */
  modelConfigStale?: boolean
  configuring?: Promise<void> | null
  turn: ActiveTurn | null
  /** 没有活动 prompt 时（后台通知轮）用来推通知的连接 */
  lastCx: AgentContext | null
}

export interface RuntimeOptions {
  engine: Engine
  profileDir: string
  /** 团队配置同步；本地 profile 没有 */
  configSync?: ConfigSync
  resourceSync?: ResourceSync
  /** 本机偏好和 MCP；模型配置只驻留服务端目录的内存视图 */
  local: LocalConfig
  log?: (line: string) => void
  onSessionDeleted?: (sessionId: string) => void
}

export class Runtime {
  readonly app: AgentApp
  private engine: Engine
  readonly profileDir: string
  private readonly configSync: ConfigSync | null
  private readonly resources: ResourceSync | null
  private readonly local: LocalConfig
  private readonly models: ModelRegistry
  private restartPending = false
  private store: SessionStore
  private projects: ProjectStore
  private sessions = new Map<string, LiveSession>()
  private sourceSessions = new Map<string, string>()
  private clients = new Set<AgentContext>()
  private log: (line: string) => void
  private readonly onSessionDeleted?: (sessionId: string) => void
  private engineStarted: Promise<void> | null = null

  constructor(opts: RuntimeOptions) {
    this.engine = opts.engine
    this.profileDir = opts.profileDir
    this.configSync = opts.configSync ?? null
    this.resources = opts.resourceSync ?? null
    this.local = opts.local
    this.configSync?.on('changed', () => void this.applyConfigChange().catch((error) => this.log((error as Error).message)))
    this.configSync?.on('status', () => this.broadcast('_monkeyai/config/changed', {}))
    this.models = new ModelRegistry(opts.local, this.configSync)
    this.store = new SessionStore(opts.profileDir)
    this.projects = new ProjectStore(opts.profileDir)
    this.log = opts.log ?? (() => {})
    this.onSessionDeleted = opts.onSessionDeleted
    this.app = this.buildApp()
    this.bindEngine()
    // 本机规则启动时物化，服务端资源在目录拉取完成后再生成。
    this.materializeResources()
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

  private bindEngine(): void {
    this.engine.on('message', (exchange) => this.onEngineMessage(exchange))
    this.engine.on('event', (ev) => this.onEngineEvent(ev))
    this.engine.on('permission', (req) => void this.onPermission(req))
    this.engine.on('question', (req) => void this.onQuestion(req))
    this.engine.on('requestCancelled', (info) => {
      // 引擎那边的审批/提问已作废（轮次取消或超时），让 UI 把卡片收掉
      const s = this.sessions.get(info.sessionId)
      const cx = s?.turn?.cx ?? s?.lastCx
      if (cx) void cx.notify('_monkeyai/session/request_cancelled', { sessionId: info.sessionId, requestId: info.requestId, reason: info.reason }).catch(() => {})
    })
    this.engine.on('turnStarted', ({ sessionId }) => {
      const s = this.sessions.get(sessionId)
      if (s) this.setStatus(s, 'running')
    })
    this.engine.on('turnStopped', (info) => this.onTurnStopped(info))
    this.engine.on('dropped', (count) => this.log(`engine dropped ${count} delta events`))
    this.engine.on('log', (line) => this.log(`[engine] ${line}`))
    this.engine.on('exit', (code) => {
      this.log(`engine exited (${code})`)
      this.engineStarted = null
      // 本地和解：运行中的会话标为中断，挂起的 prompt 结束
      for (const s of this.sessions.values()) {
        s.engineActive = false
        if (s.turn || this.store.hasPending(s.stored.id) || s.stored.status === 'running') {
          this.finishTurn(s, { sessionId: s.stored.id, stopReason: 'interrupted' })
        }
      }
    })
  }

  // ---------- ACP 应用 ----------

  private buildApp(): AgentApp {
    return (
      agent({ name: 'monkeyai-runtime' })
        .onConnect((conn) => {
          this.clients.add(conn.client)
          void conn.closed.then(() => this.clients.delete(conn.client))
        })
        .onRequest(methods.agent.initialize, () => ({
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: false, embeddedContext: true },
            sessionCapabilities: { list: {}, delete: {}, close: {} },
          },
          agentInfo: { name: 'monkeyai-runtime', version: RUNTIME_VERSION },
        }))
        .onRequest(methods.agent.authenticate, () => ({}))
        .onRequest(
          '_monkeyai/projects/list',
          (p) => p as Record<string, never>,
          () => this.projects.list(),
        )
        .onRequest(
          '_monkeyai/projects/create',
          (p) => p as ProjectInput,
          ({ params }) => this.projects.create(params),
        )
        .onRequest(methods.agent.session.new, async ({ params, client }) => this.newSession(params.cwd, params._meta ?? null, client))
        .onRequest(methods.agent.session.load, async ({ params, client }) => this.loadSession(params.sessionId, client))
        .onRequest(methods.agent.session.list, () => ({
          sessions: this.store.list().map((s) => ({
            sessionId: s.id,
            cwd: s.cwd,
            title: s.title ?? null,
            updatedAt: s.updatedAt,
            _meta: { status: s.status, ...(s.projectId ? { projectId: s.projectId } : {}), ...(s.isDefaultWorkspace ? { isDefaultWorkspace: true } : {}) },
          })),
        }))
        .onRequest(methods.agent.session.delete, async ({ params }) => {
          await this.closeSession(params.sessionId)
          this.store.delete(params.sessionId)
          this.onSessionDeleted?.(params.sessionId)
          return {}
        })
        .onRequest(methods.agent.session.close, async ({ params }) => {
          await this.closeSession(params.sessionId)
          return {}
        })
        .onRequest(methods.agent.session.setMode, async ({ params, client }) => {
          const s = this.mustSession(params.sessionId)
          return this.configureSession(s, async () => {
            if (!MODES.some((mode) => mode.id === params.modeId)) throw RequestError.invalidParams({ reason: 'unknown_permission_mode' })
            await this.ensureEngine()
            if (!s.engineActive) {
              await this.engine.createSession({
                cwd: s.stored.cwd,
                resume: s.stored.id,
                permissionMode: s.stored.mode as PermissionMode,
                ...this.sessionConfig(s.stored.model, s.stored.thinking ?? null),
              })
              s.engineActive = true
            }
            const mode = await this.engine.switchMode(s.stored.id, params.modeId as PermissionMode)
            const update: SessionUpdate = { sessionUpdate: 'current_mode_update', currentModeId: mode }
            const eventSeq = this.store.setState(s.stored.id, { mode })
            await client.notify(methods.client.session.update, { sessionId: s.stored.id, update, _meta: { eventSeq } })
            return {}
          })
        })
        .onRequest(methods.agent.session.prompt, async ({ params, client }) => this.prompt(params.sessionId, params.prompt, client))
        .onNotification(methods.agent.session.cancel, async ({ params }) => {
          const s = this.sessions.get(params.sessionId)
          if (!s?.turn) return
          if (s.turn.preparing) {
            this.finishTurn(s, { sessionId: s.stored.id, stopReason: 'interrupted' })
            return
          }
          await this.engine.cancel(s.stored.id)
        })
        // 文件位置游标；只读取需要的 replay 页，不装载整个会话。
        .onRequest(
          '_monkeyai/session/messages',
          (p) => p as { sessionId: string; limit?: number; cursor?: string },
          ({ params }) => {
            if (!this.store.get(params.sessionId)) throw RequestError.resourceNotFound(params.sessionId)
            return this.store.page(params.sessionId, { limit: params.limit, cursor: params.cursor })
          },
        )
        .onRequest(
          '_monkeyai/session/files/preview',
          (p) => p as { sessionId: string; path: string; toolCallId?: string; messageId?: string },
          ({ params }) => previewSessionFile(this.store, params.sessionId, params.path, params.toolCallId, params.messageId),
        )
        .onRequest(
          '_monkeyai/workspace/list',
          (p) => p as { sessionId: string; path?: string; offset?: number },
          ({ params }) => listWorkspace(this.store, params.sessionId, params.path, params.offset),
        )
        .onRequest(
          '_monkeyai/workspace/read',
          (p) => p as { sessionId: string; path: string },
          ({ params }) => readWorkspaceFile(this.store, params.sessionId, params.path),
        )
        .onRequest(
          '_monkeyai/workspace/changes',
          (p) => p as { sessionId: string },
          ({ params }) => workspaceChanges(this.store, params.sessionId),
        )
        .onRequest(
          '_monkeyai/workspace/diff',
          (p) => p as { sessionId: string; path: string },
          ({ params }) => workspaceDiff(this.store, params.sessionId, params.path),
        )
        // 手动命名优先于引擎后续自动生成的标题。
        .onRequest(
          '_monkeyai/session/rename',
          (p) => p as { sessionId: string; title: string },
          ({ params }) => {
            const stored = this.store.get(params.sessionId)
            if (!stored) throw RequestError.resourceNotFound(params.sessionId)
            const title = String(params.title ?? '')
              .trim()
              .slice(0, 120)
            const state = { title, titleSource: title ? ('user' as const) : undefined }
            const eventSeq = this.store.setState(stored.id, state)
            this.broadcast('_monkeyai/session/state', { sessionId: stored.id, state, finish: false, eventSeq })
            return { title }
          },
        )
        .onRequest(
          '_monkeyai/runtime/status',
          (p) => p as Record<string, never>,
          () => ({
            serverUrl: this.configSync?.serverUrl,
            engine: this.engine.info,
            engineBin: (this.engine as { bin?: string }).bin ?? null,
            engineDir: config.engineDirOf(this.profileDir),
            profileDir: this.profileDir,
            sessions: [...this.sessions.values()].map((s) => ({ id: s.stored.id, status: s.stored.status, engineActive: s.engineActive })),
          }),
        )
        // 设置页：模型操作走服务端，其余本机配置由 LocalConfig 保存。
        .onRequest(
          '_monkeyai/config/get',
          (p) => p as Record<string, never>,
          () => this.configView(),
        )
        // 只记住下次选择模型的初始深度，不修改已有会话。
        .onRequest(
          '_monkeyai/preferences/model-thinking/set',
          (p) => p as { model: string; thinking: ModelThinking },
          ({ params }) => {
            const model = this.models.list().find((model) => model.id === params.model)
            if (!model) throw RequestError.resourceNotFound(params.model)
            const thinking = validateThinking(model.protocol, params.thinking)
            this.local.rememberThinking(model.id, thinking)
            return { model: model.id, thinking }
          },
        )
        // 给会话换模型：内联新配置，引擎不用重启。
        .onRequest(
          '_monkeyai/session/model/set',
          (p) => p as { sessionId: string; model: string; thinking?: ModelThinking | null },
          ({ params, client }) => {
            const s = this.mustSession(params.sessionId)
            return this.configureSession(s, async () => {
              const configuration = this.sessionConfig(params.model, Object.hasOwn(params, 'thinking') ? params.thinking! : (this.local.modelThinking()[params.model] ?? null))
              const thinking = configuration.modelConfig.thinking
              await this.ensureEngine()
              const r = s.engineActive
                ? await this.engine.switchModel(s.stored.id, params.model, configuration.modelConfig)
                : await this.engine.createSession({ cwd: s.stored.cwd, resume: s.stored.id, permissionMode: s.stored.mode as PermissionMode, ...configuration })
              s.engineActive = true
              s.lastCx = client
              this.writeState(s, { model: params.model, thinking, ...(r.contextWindow ? { context: { used: s.stored.context?.used ?? 0, window: r.contextWindow } } : {}) })
              s.modelConfigStale = JSON.stringify(configuration.modelConfig) !== JSON.stringify(this.models.runtimeConfig(params.model, thinking))
              return { model: s.stored.model, thinking, contextWindow: r.contextWindow ?? null }
            })
          },
        )
        .onRequest(
          '_monkeyai/session/thinking/set',
          (p) => p as { sessionId: string; thinking: ModelThinking | null },
          ({ params, client }) => {
            const s = this.mustSession(params.sessionId)
            return this.configureSession(s, async () => {
              if (!Object.hasOwn(params, 'thinking')) throw RequestError.invalidParams({ reason: 'thinking_required' })
              const configuration = this.sessionConfig(s.stored.model, params.thinking)
              let thinking = configuration.modelConfig.thinking
              await this.ensureEngine()
              if (!s.engineActive) {
                await this.engine.createSession({ cwd: s.stored.cwd, resume: s.stored.id, permissionMode: s.stored.mode as PermissionMode, ...configuration })
                s.engineActive = true
                s.modelConfigStale = JSON.stringify(configuration.modelConfig) !== JSON.stringify(this.models.runtimeConfig(s.stored.model!, thinking))
              } else {
                thinking = await this.engine.setThinking(s.stored.id, thinking)
              }
              s.lastCx = client
              this.writeState(s, { thinking })
              return { thinking }
            })
          },
        )
        .onRequest(
          '_monkeyai/config/models/get',
          (p) => p as { id: string },
          ({ params }) => this.requireCatalog().getModel(params.id),
        )
        .onRequest(
          '_monkeyai/users/search',
          (p) => p as { q: string; limit?: number },
          ({ params }) => this.requireCatalog().searchUsers(params.q, params.limit),
        )
        .onRequest(
          '_monkeyai/config/models/recipients',
          (p) => p as { id: string },
          ({ params }) => this.requireCatalog().getModelRecipients(params.id),
        )
        .onRequest(
          '_monkeyai/config/models/share',
          (p) => p as { id: string; user_ids: string[] },
          async ({ params }) => {
            await this.requireCatalog().shareModel(params.id, params.user_ids)
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/config/models/unshare',
          (p) => p as { id: string; user_ids: string[] },
          async ({ params }) => {
            await this.requireCatalog().revokeModelShare(params.id, params.user_ids)
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/config/models/save',
          (p) => p as { id?: string; input: UserModelInput },
          async ({ params }) => {
            const item = await this.requireCatalog().saveModel(params.id ?? null, params.input)
            if (!this.local.defaultModel()) this.local.setDefaultModel(item.id)
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/config/models/delete',
          (p) => p as { id: string },
          async ({ params }) => {
            await this.requireCatalog().deleteModel(params.id)
            if (this.local.defaultModel() === params.id) this.local.setDefaultModel(null)
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/config/models/default',
          (p) => p as { id: string },
          ({ params }) => {
            if (!this.models.list().some((m) => m.id === params.id)) throw RequestError.invalidParams({ reason: 'unknown_model' })
            this.local.setDefaultModel(params.id)
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/config/sync',
          (p) => p as Record<string, never>,
          async () => {
            await this.requireCatalog().refresh()
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/resources/get',
          (p) => p as { kind: ManagedResourceType; id: string },
          ({ params }) => this.requireCatalog().resourceClient.get(params.kind, params.id),
        )
        .onRequest(
          '_monkeyai/resources/save',
          (p) => p as { kind: ManagedResourceType; id?: string; etag?: string; input: ResourceInputs[ManagedResourceType] },
          ({ params }) => this.resourceMutation((client) => client.save(params.kind, params.input, params.id, params.etag)),
        )
        .onRequest(
          '_monkeyai/resources/delete',
          (p) => p as { kind: ManagedResourceType; id: string; etag: string },
          ({ params }) => this.resourceMutation((client) => client.delete(params.kind, params.id, params.etag)),
        )
        .onRequest(
          '_monkeyai/resources/providers',
          (p) => p as Record<string, never>,
          () => this.requireCatalog().resourceClient.providers(),
        )
        .onRequest(
          '_monkeyai/resources/skills/content',
          (p) => p as { id: string },
          ({ params }) => {
            if (!this.resources) throw new Error('skill_content_unavailable')
            return this.resources.skillContent(params.id)
          },
        )
        .onRequest(
          '_monkeyai/resources/skills/manifest',
          (p) => p as { id: string },
          ({ params }) => this.requireCatalog().resourceClient.skillManifest(params.id),
        )
        .onRequest(
          '_monkeyai/resources/skills/discover',
          (p) => p as { paths: string[] },
          ({ params }) => inspectSkillImports(params.paths),
        )
        .onRequest(
          '_monkeyai/resources/skills/import',
          (p) => p as { path: string; id?: string; etag?: string },
          ({ params }) => this.resourceMutation((client) => client.importSkill(params.path, params.id, params.etag)),
        )
        .onRequest(
          '_monkeyai/resources/skills/create',
          (p) => p as { name: string; description: string; content: string },
          ({ params }) => this.resourceMutation((client) => client.createSkill(params)),
        )
        .onRequest(
          '_monkeyai/resources/recipients',
          (p) => p as { kind: ShareableResourceType; id: string },
          ({ params }) => (params.kind === 'model' ? this.requireCatalog().getModelRecipients(params.id) : this.requireCatalog().resourceClient.recipients(params.kind, params.id)),
        )
        .onRequest(
          '_monkeyai/resources/share',
          (p) => p as { kind: ShareableResourceType; id: string; user_ids: string[]; remove?: boolean },
          async ({ params }) => {
            if (params.kind === 'model') {
              if (params.remove) await this.requireCatalog().revokeModelShare(params.id, params.user_ids)
              else await this.requireCatalog().shareModel(params.id, params.user_ids)
              return { config: await this.configView() }
            }
            const kind = params.kind
            return this.resourceMutation((client) => client.share(kind, params.id, params.user_ids, params.remove))
          },
        )
        .onRequest(
          '_monkeyai/resources/connectors/credential',
          (p) => p as { id: string; headers: Record<string, string> | null },
          ({ params }) => this.resourceMutation((client) => client.setCredential(params.id, params.headers)),
        )
        .onRequest(
          '_monkeyai/resources/connectors/test',
          (p) => p as { id: string },
          ({ params }) => this.resourceMutation((client) => client.testConnector(params.id)),
        )
        .onRequest(
          '_monkeyai/resources/connectors/tools',
          (p) => p as { id: string },
          ({ params }) => this.requireCatalog().resourceClient.tools(params.id),
        )
        .onRequest(
          '_monkeyai/resources/connectors/authorize',
          (p) => p as { id: string },
          ({ params }) => this.requireCatalog().resourceClient.authorizeConnector(params.id),
        )
        .onRequest(
          '_monkeyai/resources/connectors/authorization',
          (p) => p as { id: string },
          ({ params }) => this.requireCatalog().resourceClient.authorization(params.id),
        )
        .onRequest(
          '_monkeyai/config/mcp/set',
          (p) => p as { servers: McpServer[] },
          ({ params }) => {
            this.local.setMcp(params.servers ?? [])
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/config/rules/set',
          (p) => p as { content: string },
          ({ params }) => {
            this.local.setMyRules(String(params.content ?? ''))
            this.materializeResources()
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/config/workspace/set',
          (p) => p as { additional_directories: string[] },
          ({ params }) => {
            this.local.setAdditionalDirectories(params.additional_directories ?? [])
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/config/experts/set',
          (p) => p as { experts: Omit<config.Expert, 'source'>[] },
          async ({ params }) => {
            config.setExperts(
              this.profileDir,
              params.experts ?? [],
              new Set([...(await this.builtinExperts()).map((e) => e.id), ...(this.resources?.serverExperts() ?? []).map((e) => e.id)]),
            )
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/config/skills/import',
          (p) => p as { path: string },
          ({ params }) => {
            config.importSkill(this.profileDir, params.path)
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/config/skills/remove',
          (p) => p as { name: string },
          ({ params }) => {
            config.removeSkill(this.profileDir, params.name)
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/runtime/restart',
          (p) => p as Record<string, never>,
          async () => {
            await this.restartEngine()
            return {}
          },
        )
    )
  }

  // ---------- 会话 ----------

  private mustSession(id: string): LiveSession {
    const s = this.sessions.get(id) ?? this.rehydrate(id)
    if (!s) throw RequestError.resourceNotFound(id)
    return s
  }

  private rehydrate(id: string): LiveSession | null {
    const stored = this.store.get(id)
    if (!stored) return null
    const live: LiveSession = { stored, streamed: '', lastEvent: null, engineActive: false, turn: null, lastCx: null }
    this.sessions.set(id, live)
    return live
  }

  private requireCatalog(): ConfigSync {
    if (!this.configSync) throw RequestError.invalidRequest('需要登录服务器后管理资源')
    return this.configSync
  }

  private async resourceMutation<T>(operation: (client: ResourceClient) => Promise<T>) {
    const catalog = this.requireCatalog()
    const result = await operation(catalog.resourceClient)
    await catalog.refreshAfterMutation()
    return { result, config: await this.configView() }
  }

  private expertModel(expertId: string): string | undefined {
    const server = this.resources?.serverExperts().find((e) => e.id === expertId)
    const id = server ? server.manifest?.default_model_id : config.getExperts(this.profileDir).find((e) => e.id === expertId)?.model
    return id && this.models.runtimeConfig(id) ? id : undefined
  }

  private sessionConfig(id: string | undefined, thinking: ModelThinking | null = null) {
    const modelConfig = id ? this.models.runtimeConfig(id, thinking) : null
    if (!id || !modelConfig) throw RequestError.invalidParams({ reason: 'model_unavailable' })
    const key = this.configSync?.key()
    const connectors = key
      ? (this.resources?.connectors() ?? []).flatMap((connector) => {
          if (!isCallableConnector(connector)) return []
          const gateway = connector.mcp_gateway
          return [{ name: connectorName(connector.id), transport: 'streamable-http' as const, url: gateway.url, headers: { Authorization: `Bearer ${key.api_key}` } }]
        })
      : []
    return { model: id, modelConfig, mcpConfig: { servers: [...this.local.mcpConfig(), ...connectors] } }
  }

  private async ensureActive(s: LiveSession): Promise<void> {
    const configuration = this.sessionConfig(s.stored.model, s.stored.thinking ?? null)
    await this.ensureEngine()
    await s.configuring
    if (s.engineActive) {
      if (s.modelConfigStale && !s.turn && s.stored.status !== 'running') {
        await this.applySessionConfig(s)
      }
      return
    }
    await this.engine.createSession({ cwd: s.stored.cwd, resume: s.stored.id, permissionMode: s.stored.mode as PermissionMode, ...configuration })
    s.engineActive = true
    s.modelConfigStale = JSON.stringify(configuration.modelConfig) !== JSON.stringify(this.models.runtimeConfig(s.stored.model!, s.stored.thinking ?? null))
    if (s.modelConfigStale) await this.applySessionConfig(s)
  }

  /** 会话配置与新输入串行；引擎成功后才提交该会话的设置。 */
  private configureSession<T>(s: LiveSession, operation: () => Promise<T>): Promise<T> {
    const previous = s.configuring ?? Promise.resolve()
    const task = previous.then(async () => {
      if (this.sessions.get(s.stored.id) !== s) throw RequestError.resourceNotFound(s.stored.id)
      if (s.turn || s.stored.status === 'running' || this.store.hasPending(s.stored.id)) throw RequestError.invalidParams({ reason: 'session_running' })
      try {
        return await operation()
      } catch (error) {
        // Preserve actionable engine errors instead of letting ACP hide them
        // behind an Internal error envelope.
        if (error instanceof EngineRpcError) throw new RequestError(error.code, error.message)
        throw error
      }
    })
    const settled = task.then(
      () => {},
      () => {},
    )
    s.configuring = settled
    void settled.then(() => {
      if (s.configuring === settled) s.configuring = null
    })
    return task
  }

  private async applySessionConfig(s: LiveSession): Promise<void> {
    while (s.engineActive && s.modelConfigStale) {
      if (s.configuring) {
        await s.configuring
        continue
      }
      await this.configureSession(s, async () => {
        const { model, modelConfig } = this.sessionConfig(s.stored.model, s.stored.thinking ?? null)
        await this.engine.switchModel(s.stored.id, model, modelConfig)
        s.modelConfigStale = JSON.stringify(modelConfig) !== JSON.stringify(this.models.runtimeConfig(s.stored.model!, s.stored.thinking ?? null))
      })
    }
  }

  private modeState(mode: string): SessionModeState {
    return { currentModeId: mode, availableModes: MODES }
  }

  private async newSession(cwd: string, meta: Record<string, unknown> | null, cx: AgentContext): Promise<NewSessionResponse> {
    const projectId = typeof meta?.projectId === 'string' && meta.projectId ? meta.projectId : undefined
    if (projectId) {
      const project = this.projects.get(projectId)
      if (!project) throw RequestError.resourceNotFound(projectId)
      if (project.cwd !== cwd) throw RequestError.invalidParams({ reason: 'project_folder_mismatch' })
    }
    const mode = (typeof meta?.mode === 'string' ? meta.mode : 'auto') as PermissionMode
    if (!MODES.some((item) => item.id === mode)) throw RequestError.invalidParams({ reason: 'unknown_permission_mode' })
    const expertId = typeof meta?.profile === 'string' && meta.profile ? meta.profile : undefined
    // 模型优先级：显式指定 > 专家的默认模型 > 全局默认
    const modelId = (typeof meta?.model === 'string' && meta.model) || (expertId ? this.expertModel(expertId) : undefined) || this.models.defaultId() || undefined
    const selectedThinking = meta && Object.hasOwn(meta, 'thinking') ? meta.thinking : modelId ? this.local.modelThinking()[modelId] : null
    const configuration = this.sessionConfig(modelId, (selectedThinking ?? null) as ModelThinking | null)
    const thinking = configuration.modelConfig.thinking
    await this.ensureEngine()
    const isDefaultWorkspace = !cwd.trim()
    if (isDefaultWorkspace) {
      const workspaces = join(this.profileDir, 'workspaces')
      mkdirSync(workspaces, { recursive: true, mode: 0o700 })
      cwd = mkdtempSync(join(workspaces, 'chat-'))
    }
    const r = await this.engine.createSession({ cwd, ...configuration, permissionMode: mode, expertId }).catch((error) => {
      // 只移除本次创建的空目录；如果引擎已写入文件，就保留它们。
      if (isDefaultWorkspace) {
        try {
          rmdirSync(cwd)
        } catch {}
      }
      throw error
    })
    if (!isDefaultWorkspace) this.local.setLastWorkspace(cwd)
    const now = new Date().toISOString()
    const stored = this.store.create({
      id: r.sessionId,
      projectId,
      cwd,
      isDefaultWorkspace: isDefaultWorkspace || undefined,
      model: modelId,
      thinking,
      mode,
      status: 'created',
      createdAt: now,
      updatedAt: now,
      context: r.contextWindow ? { used: 0, window: r.contextWindow } : undefined,
    })
    this.sessions.set(stored.id, {
      stored,
      streamed: '',
      lastEvent: null,
      engineActive: true,
      turn: null,
      lastCx: cx,
      modelConfigStale: JSON.stringify(configuration.modelConfig) !== JSON.stringify(this.models.runtimeConfig(modelId!, thinking)),
    })
    return {
      sessionId: stored.id,
      modes: this.modeState(mode),
      _meta: { cwd, isDefaultWorkspace, model: modelId, thinking, contextWindow: r.contextWindow ?? null, ...(projectId ? { projectId } : {}) },
    }
  }

  private async loadSession(id: string, cx: AgentContext): Promise<LoadSessionResponse> {
    const s = this.mustSession(id)
    s.lastCx = cx
    await this.ensureActive(s)
    // 有界回放；完整历史通过扩展方法的 cursor 分页读取。这条路径不记新事件。
    const page = this.store.page(id, { limit: 100 })
    for (const m of page.messages) {
      const replay = (update: SessionUpdate) =>
        cx.notify(methods.client.session.update, { sessionId: id, update, _meta: { messageId: m.id, eventSeq: page.eventSeq, replay: true } })
      for (const part of m.parts) {
        if (part.type === 'tool_call') {
          const tool = page.toolCalls[part.toolCallId]
          if (tool) await replay(this.toolCallUpdate(tool, true))
        } else if (part.type === 'file') {
          await replay({ sessionUpdate: 'user_message_chunk', content: { type: 'resource_link', uri: part.uri, name: part.name } })
        } else {
          const sessionUpdate = part.type === 'thought' ? 'agent_thought_chunk' : m.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk'
          await replay({ sessionUpdate, content: { type: 'text', text: part.text } })
        }
      }
    }
    return { modes: this.modeState(s.stored.mode), _meta: { eventSeq: page.eventSeq, history: { hasMore: page.hasMore, nextCursor: page.nextCursor } } }
  }

  private async closeSession(id: string): Promise<void> {
    const s = this.sessions.get(id)
    if (!s) return
    if (s.turn?.preparing) this.finishTurn(s, { sessionId: id, stopReason: 'interrupted' })
    else if (s.turn) await this.engine.cancel(id).catch(() => {})
    if (s.engineActive) await this.engine.destroySession(id).catch(() => {})
    s.engineActive = false
    if (this.store.hasPending(id)) this.finishTurn(s, { sessionId: id, stopReason: 'interrupted' })
    this.store.release(id)
    this.sessions.delete(id)
    for (const [source, root] of this.sourceSessions) if (root === id) this.sourceSessions.delete(source)
  }

  // ---------- prompt / turn ----------

  private async prompt(id: string, blocks: ContentBlock[], cx: AgentContext): Promise<PromptResponse> {
    const s = this.mustSession(id)
    if (s.turn || this.store.hasPending(id)) throw RequestError.invalidRequest('session is busy')
    await this.ensureActive(s)
    s.lastCx = cx

    const text = blocks
      .map((b) => (b.type === 'text' ? b.text : b.type === 'resource_link' && !b.uri.startsWith('file:') ? `@${b.uri}` : ''))
      .filter(Boolean)
      .join('\n')
    const attachments = blocks
      .filter((b) => b.type === 'resource_link' && b.uri.startsWith('file:'))
      .map((b) => ({ path: fileURLToPath((b as { uri: string }).uri), name: (b as { name: string }).name }))
    if (!text.trim() && !attachments.length) throw RequestError.invalidParams({ reason: 'empty_prompt' })

    if (s.turn || this.store.hasPending(id)) throw RequestError.invalidRequest('session is busy')
    s.streamed = ''

    return new Promise<PromptResponse>((resolve, reject) => {
      const turn: ActiveTurn = { cx, resolve, reject, preparing: attachments.length ? new AbortController() : undefined }
      s.turn = turn
      void (async () => {
        if (!attachments.length) return this.engine.sendMessage(id, text)
        const signal = turn.preparing!.signal
        const prepared = await stageAttachments(s.stored.cwd, attachments, signal)
        if (s.turn !== turn || signal.aborted) {
          await prepared.discard()
          return
        }
        delete turn.preparing
        await this.engine.sendMessage(id, attachmentMessage(text, prepared.references))
      })().catch((err: Error) => {
        if (s.turn === turn) this.finishTurn(s, { sessionId: id, stopReason: 'error', error: err.message })
      })
    })
  }

  private onTurnStopped(info: EngineTurnStopped): void {
    const s = this.sessions.get(info.sessionId)
    if (!s) return
    this.finishTurn(s, info)
  }

  private finishTurn(s: LiveSession, info: EngineTurnStopped): void {
    if (this.restartPending) queueMicrotask(() => void this.applyConfigChange())
    const turn = s.turn
    turn?.preparing?.abort()
    s.turn = null
    const status = info.stopReason === 'complete' ? 'idle' : info.stopReason === 'interrupted' ? 'interrupted' : info.stopReason === 'error' ? 'error' : 'idle'
    this.writeState(
      s,
      {
        status,
        ...(status === 'error' ? { lastError: info.error ?? 'turn failed' } : {}),
        ...(info.contextUsed !== undefined && info.contextWindow ? { context: { used: info.contextUsed, window: info.contextWindow } } : {}),
      },
      true,
    )
    s.streamed = ''
    this.store.flush(s.stored.id)
    if (!turn) return
    if (info.stopReason === 'error') {
      const message = info.error ?? 'turn failed'
      turn.reject(message.startsWith('attachment_') ? new RequestError(-32000, message) : new Error(message))
      return
    }
    const stopReason: StopReason = info.stopReason === 'interrupted' ? 'cancelled' : info.stopReason === 'max_turns' ? 'max_turn_requests' : 'end_turn'
    const u = info.usage
    const response: PromptResponse = {
      stopReason,
      usage: u
        ? {
            inputTokens: u.input_tokens ?? 0,
            outputTokens: u.output_tokens ?? 0,
            totalTokens: (u.input_tokens ?? 0) + (u.output_tokens ?? 0),
            cachedReadTokens: u.cache_read_input_tokens ?? null,
            cachedWriteTokens: u.cache_creation_input_tokens ?? null,
          }
        : null,
    }
    turn.resolve(response)
  }

  private writeState(s: LiveSession, state: Partial<StoredSession>, finish = false): void {
    const eventSeq = this.store.setState(s.stored.id, state, finish)
    const cx = s.turn?.cx ?? s.lastCx
    if (cx) void cx.notify('_monkeyai/session/state', { sessionId: s.stored.id, state, finish, eventSeq }).catch(() => {})
  }

  private setStatus(s: LiveSession, status: StoredSession['status']): void {
    this.writeState(s, { status })
  }

  // ---------- 事件翻译 ----------

  private onEngineMessage(exchange: EngineExchange): void {
    const parent = exchange.message.params?.parent_session_id
    const id = this.sessions.has(exchange.sessionId)
      ? exchange.sessionId
      : (this.sourceSessions.get(exchange.sessionId) ?? (typeof parent === 'string' ? (this.sessions.has(parent) ? parent : this.sourceSessions.get(parent)) : undefined))
    const s = id ? this.sessions.get(id) : undefined
    if (!s) return
    this.sourceSessions.set(exchange.sessionId, s.stored.id)
    s.lastEvent = this.store.record(s.stored.id, { direction: exchange.direction, message: exchange.message, requestMethod: exchange.requestMethod })
  }

  private notifyClient(s: LiveSession, update: SessionUpdate): void {
    const eventSeq = s.lastEvent?.eventSeq ?? this.store.sequence(s.stored.id)
    const message = this.store.activeMessage(s.stored.id)
    const messageId = s.lastEvent?.messageId ?? message?.id
    const fileUpdate = update.sessionUpdate === 'tool_call_update' && update.status === 'completed' && ['Write', 'Edit', 'NotebookEdit', 'apply_patch'].includes(update.name ?? '')
    const cx = s.turn?.cx ?? s.lastCx ?? [...this.clients].at(-1)
    if (cx)
      void cx
        .notify(methods.client.session.update, {
          sessionId: s.stored.id,
          update,
          _meta: { eventSeq, messageId, ...(fileUpdate ? { files: s.stored.files ?? [], ...(message ? { messageFiles: message.files ?? [] } : {}) } : {}) },
        })
        .catch((err: Error) => this.log('notify failed: ' + err.message))
    if (!s.turn && s.lastEvent?.finished) {
      s.lastEvent.finished = false
      this.writeState(s, { status: s.stored.status }, true)
    }
  }

  private onEngineEvent(ev: EngineEvent): void {
    const s = this.sessions.get(ev.session_id)
    if (!s) return
    // 子代理的事件先只记日志，不混进主消息流（第一版）
    if (ev.parent_session_id) return
    const data = (ev.data ?? {}) as Record<string, unknown>
    switch (ev.type) {
      case 'model_delta': {
        const text = String(data.text ?? '')
        if (!text) return
        s.streamed += text
        this.notifyClient(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
        return
      }
      case 'thinking_delta': {
        const text = String(data.text ?? '')
        if (!text) return
        this.notifyClient(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } })
        return
      }
      case 'model_done': {
        // 权威全文对账：流式片段可能在背压下丢失
        const full = String(data.text ?? '')
        if (!full) return
        const streamedThisMessage = s.streamed
        if (full.startsWith(streamedThisMessage) && full.length > streamedThisMessage.length) {
          const rest = full.slice(streamedThisMessage.length)
          this.notifyClient(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: rest } })
        }
        // 一条 turn 里可能有多段 model_done（工具调用之间），累计流式计数从头开始
        s.streamed = ''
        return
      }
      case 'tool_call': {
        const id = String(data.id ?? ev.tool_call_id)
        const name = String(data.name ?? '')
        const input = data.input
        const t: StoredToolCall = { id, name, title: toolTitle(name, input), kind: toolKind(name), status: 'in_progress', input, startedAt: Date.now() }
        this.notifyClient(s, this.toolCallUpdate(t, false))
        return
      }
      case 'tool_result': {
        const id = ev.tool_call_id ?? ''
        const previous = this.store.pendingTool(s.stored.id, id)
        const t: StoredToolCall = previous
          ? { ...previous }
          : { id, name: String(data.name ?? ''), title: String(data.name ?? id), kind: 'other', status: 'in_progress', startedAt: Date.now() }
        t.status = data.is_error ? 'failed' : 'completed'
        t.output = typeof data.content === 'string' ? data.content : JSON.stringify(data.content ?? '')
        t.isError = Boolean(data.is_error)
        t.endedAt = Date.now()
        this.notifyClient(s, this.toolCallUpdate(t, true))
        return
      }
      case 'agent_result': {
        const id = ev.tool_call_id ?? ''
        const previous = this.store.pendingTool(s.stored.id, id)
        const t: StoredToolCall = previous
          ? { ...previous }
          : { id, name: String(data.name ?? ''), title: String(data.name ?? id), kind: 'other', status: 'in_progress', startedAt: Date.now() }
        t.output = String(data.content ?? '')
        t.status = data.status === 'error' ? 'failed' : 'completed'
        this.notifyClient(s, this.toolCallUpdate(t, true))
        return
      }
      case 'todo_update': {
        const todos = (data.todos as Record<string, unknown>[]) ?? []
        this.notifyClient(s, {
          sessionUpdate: 'plan',
          entries: todos.map((t) => ({
            content: String(t.subject ?? t.content ?? t.title ?? t.description ?? ''),
            status: t.status === 'completed' || t.status === 'done' ? 'completed' : t.status === 'in_progress' ? 'in_progress' : 'pending',
            priority: 'medium',
          })),
        })
        return
      }
      case 'usage': {
        const used = Number(data.context_used ?? 0)
        const size = Number(data.context_window ?? 0)
        if (Number.isFinite(used) && used >= 0 && size > 0) {
          this.notifyClient(s, { sessionUpdate: 'usage_update', used, size })
        }
        return
      }
      case 'session_summary': {
        // 原始消息已先写入并投影；将最新自动标题同步给客户端。
        if (typeof data.summary !== 'string' || !data.summary.trim() || s.stored.titleSource === 'user') return
        this.notifyClient(s, { sessionUpdate: 'session_info_update', title: s.stored.title, updatedAt: s.stored.updatedAt })
        return
      }
      case 'send_user_message': {
        const text = String(data.message ?? '')
        if (!text) return
        this.notifyClient(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
        return
      }
      case 'task_notification': {
        const desc = String(data.description ?? data.agent_type ?? '子代理')
        const status = String(data.status ?? '')
        this.notifyClient(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: `后台任务「${desc}」${status === 'completed' ? '完成' : status}` } })
        return
      }
      case 'error': {
        const kind = data.kind
        const msg = String(data.error ?? '')
        if (kind === 'transient_retry') {
          this.notifyClient(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: `上游暂时出错，正在重试（第 ${data.attempt} 次）` } })
          return
        }
        this.writeState(s, { lastError: msg })
        this.notifyClient(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `\n\n⚠️ ${msg}` } })
        return
      }
      case 'user_message':
      case 'model_start':
      case 'turn_done':
      case 'compaction':
      case 'report_findings':
        return
      default:
        this.log(`unhandled engine event: ${ev.type}`)
    }
  }

  private toolCallUpdate(t: StoredToolCall, withOutput: boolean): SessionUpdate {
    const base = {
      toolCallId: t.id,
      title: t.title,
      name: t.name,
      kind: t.kind as ToolKind,
      status: t.status,
      rawInput: t.input,
      locations: toolLocations(t.name, t.input),
    }
    if (!withOutput) return { sessionUpdate: 'tool_call', ...base }
    return {
      sessionUpdate: 'tool_call_update',
      ...base,
      content: t.output ? [{ type: 'content', content: { type: 'text', text: t.output } }] : [],
      rawOutput: t.output,
    }
  }

  // ---------- 审批 ----------

  private async onPermission(req: EnginePermissionRequest): Promise<void> {
    const s = this.sessions.get(req.sessionId)
    if (!s) {
      await this.engine.respondPermission(req.requestId, false)
      return
    }
    const cx = s.turn?.cx ?? s.lastCx ?? [...this.clients].at(-1)
    const existing = req.toolCallId ? this.store.pendingTool(s.stored.id, req.toolCallId) : undefined
    const params = {
      sessionId: s.stored.id,
      toolCall: {
        toolCallId: req.toolCallId ?? req.requestId,
        title: existing?.title ?? toolTitle(req.tool, req.input),
        name: req.tool,
        kind: toolKind(req.tool),
        status: 'pending' as const,
        rawInput: req.input,
      },
      options: PERMISSION_OPTIONS,
    }
    const method = methods.client.session.requestPermission
    try {
      if (!cx) throw new Error('No connected client')
      const result = await cx.request<RequestPermissionResponse>(method, params)
      if (!this.store.get(s.stored.id)) return
      this.store.flush(s.stored.id)
      if (result.outcome.outcome === 'cancelled') {
        await this.engine.respondPermission(req.requestId, false)
        return
      }
      const approved = result.outcome.optionId === 'allow' || result.outcome.optionId === 'allow_always'
      await this.engine.respondPermission(req.requestId, approved, result.outcome.optionId === 'allow_always')
    } catch (error) {
      if (!this.store.get(s.stored.id)) return
      await this.engine.respondPermission(req.requestId, false).catch(() => {})
    }
  }

  private async onQuestion(req: EngineQuestionRequest): Promise<void> {
    const s = this.sessions.get(req.sessionId)
    if (!s) {
      await this.engine.respondQuestion(req.requestId, [], true)
      return
    }
    const cx = s.turn?.cx ?? s.lastCx ?? [...this.clients].at(-1)
    const method = '_monkeyai/session/question'
    const params = { sessionId: s.stored.id, requestId: req.requestId, questions: req.questions }
    try {
      if (!cx) throw new Error('No connected client')
      const result = await cx.request<{ answers?: EngineAnswer[]; cancelled?: boolean }>(method, params)
      if (!this.store.get(s.stored.id)) return
      this.store.flush(s.stored.id)
      if (result.cancelled || !result.answers?.length) await this.engine.respondQuestion(req.requestId, [], true)
      else await this.engine.respondQuestion(req.requestId, result.answers)
    } catch (error) {
      if (!this.store.get(s.stored.id)) return
      await this.engine.respondQuestion(req.requestId, [], true).catch(() => {})
    }
  }

  /** 服务端资源 + 我的规则 → 引擎目录（AGENTS.md、skills/、experts/custom/） */
  private materializeResources(): void {
    if (!this.resources) {
      config.setRules(this.profileDir, this.local.myRules())
      return
    }
    try {
      this.resources.materialize(config.engineDirOf(this.profileDir), this.local.myRules(), (id) => this.models.list().find((m) => m.id === id)?.id)
    } catch (err) {
      this.log(`materialize resources failed: ${(err as Error).message}`)
    }
  }

  /** 引擎内置的专家（需要引擎在跑；没起就为空） */
  private async builtinExperts(): Promise<config.Expert[]> {
    if (!this.engineStarted) return []
    try {
      await this.engineStarted
      const cards = await this.engine.listExperts()
      return cards
        .filter((c) => c.source !== 'user' && c.source !== 'project')
        .map((c) => ({
          id: c.id,
          name: c.name,
          description: c.description ?? '',
          category: c.category,
          tags: c.tags,
          prompt: '',
          skills: c.skills ?? [],
          tools: c.tools ?? [],
          mcp_tools: c.mcp_tools ?? [],
          model: '',
          source: 'builtin' as const,
        }))
    } catch {
      return []
    }
  }

  private async configView() {
    const serverExpertIds = new Set((this.resources?.serverExperts() ?? []).map((e) => e.id))
    return {
      models: { default_model_id: this.models.defaultId() ?? '', all: this.models.list(), thinking: this.local.modelThinking(), status: this.configSync?.status() ?? null },
      mcp: this.local.listMcp(),
      rules: this.local.myRules(),
      server: {
        rules: this.resources?.serverRules() ?? [],
        skills: this.resources?.serverSkills().map(({ package_dir, ...r }) => ({ ...r, ready: Boolean(package_dir) })) ?? [],
        experts:
          this.resources?.serverExperts().map(({ manifest, ...r }) => ({
            ...r,
            prompt: manifest?.prompt ?? '',
            default_model_id: manifest?.default_model_id ?? '',
            skills: (manifest?.skills ?? []).map((s) => s.name),
          })) ?? [],
        connectors: this.resources?.connectors() ?? [],
      },
      workspace: { additional_directories: this.local.additionalDirectories(), last_workspace: this.local.lastWorkspace() },
      experts: [
        ...(await this.builtinExperts()),
        // 服务端专家也能在首页选：物化在同一个目录，引擎按 expert_id 加载
        ...(this.resources?.serverExperts() ?? [])
          .filter((e) => e.available)
          .map((e) => ({
            id: e.id,
            name: e.name,
            description: e.description,
            ownership_type: e.ownership_type,
            owner_user_id: e.owner_user_id,
            owner_name: e.owner_name,
            creator: e.creator,
            shared_users: e.shared_users,
            prompt: e.manifest?.prompt ?? '',
            skills: (e.manifest?.skills ?? []).map((s) => s.name),
            tools: [],
            mcp_tools: [],
            model: e.manifest?.default_model_id ?? '',
            source: 'server' as const,
          })),
        ...config.getExperts(this.profileDir).filter((e) => !serverExpertIds.has(e.id)),
      ],
      skills: config.getMySkills(this.profileDir),
      skillsDir: config.skillsDirOf(this.profileDir),
      engineDir: config.engineDirOf(this.profileDir),
    }
  }

  /** 团队配置或密钥变了：模型是按会话内联的，只需给活动的团队模型会话换上新配置；有会话在跑就等它结束 */
  private async applyConfigChange(): Promise<void> {
    const running = [...this.sessions.values()].some((s) => s.turn || s.stored.status === 'running')
    if (running) {
      this.restartPending = true
      this.log('team config changed; will re-apply to live sessions when idle')
      return
    }
    this.restartPending = false
    const modelIds = new Set(
      this.models
        .list()
        .filter((m) => m.ready)
        .map((m) => m.id),
    )
    for (const s of this.sessions.values()) {
      if (!s.engineActive || !s.stored.model || !modelIds.has(s.stored.model)) continue
      if (!this.models.runtimeConfig(s.stored.model)) continue
      s.modelConfigStale = true
      try {
        await this.applySessionConfig(s)
      } catch (err) {
        s.modelConfigStale = true
        this.log(`re-apply model to ${s.stored.id} failed: ${(err as Error).message}`)
      }
    }
    this.materializeResources()
    this.log('team config applied')
    this.broadcast('_monkeyai/config/changed', {})
  }

  /** 给所有连着的客户端发一条扩展通知 */
  private broadcast(method: string, params: unknown): void {
    for (const cx of this.clients) void cx.notify(method, params).catch(() => {})
  }

  /** 重启引擎让新配置生效；有会话正在跑时拒绝，避免打断任务 */
  async restartEngine(): Promise<void> {
    const running = [...this.sessions.values()].filter((s) => s.turn)
    if (running.length) throw RequestError.invalidParams({ reason: 'sessions_running', count: running.length })
    await this.engine.stop()
    this.engineStarted = null
    for (const s of this.sessions.values()) s.engineActive = false
    await this.ensureEngine()
  }

  async shutdown(): Promise<void> {
    this.configSync?.stop()
    for (const id of [...this.sessions.keys()]) await this.closeSession(id)
    this.store.flushAll()
    await this.engine.stop()
  }
}
