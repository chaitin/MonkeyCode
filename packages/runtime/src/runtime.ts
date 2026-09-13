import { resourcePresentation } from '@monkeyai/protocol/resource-ownership'
import { writeResourceCatalog } from './store/resource-catalog.ts'
import { localMcpFile } from './store/resource-paths.ts'
import { ruleFilePath } from './store/rule-files.ts'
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
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Engine, EngineEvent, EnginePermissionRequest, EngineTurnStopped, PermissionMode, EngineAnswer, EngineQuestionRequest, EngineExchange, EngineResourceConfig, EngineModelConfig, EngineSession } from './engines/types.ts'
import * as config from './engines/ohmyagent/config.ts'
import { EngineRpcError } from './engines/ohmyagent/rpc.ts'
import type { ConfigSync } from './sync/config-sync.ts'
import { connectorName, type ResourceSync } from './sync/resources.ts'
import { ResourceLibrary, serverSkillId, type CompiledExpert } from './sync/resource-library.ts'
import type { AgentConnector, ResourceIssue, CredentialInput, CredentialPatch, ManagedResourceType, ResourceInputs, ShareableResourceType, UserModelInput, ModelThinking, ProjectInput, ResourceSnapshot, ResourcePreferences, ResourcePreferenceChange, SessionResourceState } from '@monkeyai/protocol'
import type { ResourceClient } from './server/resource-client.ts'
import { changeResourcePreferences, type LocalConfig, type McpServer } from './store/local-config.ts'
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
/** 关停时给会话收尾的总预算；加上引擎 stop 的 6s 必须小于宿主的 10s 强杀 */
const CLOSE_SESSIONS_TIMEOUT_MS = 2_500

function bounded<T>(task: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined
  const limit = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms)
  })
  return Promise.race([task, limit]).finally(() => clearTimeout(timer))
}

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

/** 引擎发来的审批或提问；没有在线客户端时留在队列，连接打开本会话时再投递 */
interface PendingInteraction {
  kind: 'permission' | 'question'
  requestId: string
  method: string
  params: unknown
  /** 正在投递的连接；空表示等待客户端 */
  target: AgentContext | null
}

interface ActiveTurn {
  /** 发起本轮的连接；它断开后为空，通知改投其它打开本会话的连接 */
  cx: AgentContext | null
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
  resourceExpert?: CompiledExpert
  connectors?: AgentConnector[]
  connectorIssues?: ResourceIssue[]
  connectorError?: string
  resourceSignature?: string
  resourceSnapshot?: ResourceSnapshot
  resourceError?: string
  resourceTask?: Promise<void>
  resourcePending?: EngineResourceConfig
  resourceWanted?: boolean
  resourceInstance?: number
  activating?: Promise<EngineSession>
  turn: ActiveTurn | null
  /** 本会话最近活跃的连接（连接级上下文）；断开后为空 */
  lastCx: AgentContext | null
  /** 打开过本会话且仍在线的连接标识，会话更新与状态通知发给它们 */
  watchers: Set<unknown>
  /** 等待客户端回答的审批与提问 */
  pending: Map<string, PendingInteraction>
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
  private readonly library: ResourceLibrary
  private closing = false
  private restartPending = false
  private store: SessionStore
  private projects: ProjectStore
  private sessions = new Map<string, LiveSession>()
  private sourceSessions = new Map<string, string>()
  /** 在线连接：连接标识 → 连接级上下文 */
  private clients = new Map<unknown, AgentContext>()
  private log: (line: string) => void
  private readonly onSessionDeleted?: (sessionId: string) => void
  private engineStarted: Promise<void> | null = null
  private configViewRevision = 0
  private resourceInstanceSeq = 0

  constructor(opts: RuntimeOptions) {
    this.engine = opts.engine
    this.profileDir = opts.profileDir
    this.configSync = opts.configSync ?? null
    this.resources = opts.resourceSync ?? null
    this.local = opts.local
    this.configSync?.on('changed', () => void this.applyConfigChange().catch((error) => this.log((error as Error).message)))
    this.configSync?.on('status', () => this.broadcast('_monkeyai/config/changed', {}))
    this.models = new ModelRegistry(opts.local, this.configSync)
    this.library = new ResourceLibrary(opts.profileDir, opts.local, this.resources)
    this.log = opts.log ?? (() => {})
    this.store = new SessionStore(opts.profileDir, { onError: (id, error) => this.log(`session ${id} is unreadable and was skipped: ${error.message}`) })
    this.projects = new ProjectStore(opts.profileDir)
    this.onSessionDeleted = opts.onSessionDeleted
    this.app = this.buildApp()
    this.bindEngine()
    this.refreshResources()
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
    this.engine.on('resourcesChanged', (id, snapshot) => {
      const session = this.sessions.get(id)
      if (session?.engineActive) this.acceptResourceState(session, snapshot)
    })
    this.engine.on('message', (exchange) => this.onEngineMessage(exchange))
    this.engine.on('event', (ev) => this.onEngineEvent(ev))
    this.engine.on('permission', (req) => void this.onPermission(req))
    this.engine.on('question', (req) => void this.onQuestion(req))
    this.engine.on('requestCancelled', (info) => {
      // 引擎那边的审批/提问已作废（轮次取消或超时），让 UI 把卡片收掉
      const s = this.sessions.get(info.sessionId)
      if (!s) return
      s.pending.delete(info.requestId)
      for (const cx of this.targets(s)) void cx.notify('_monkeyai/session/request_cancelled', { sessionId: info.sessionId, requestId: info.requestId, reason: info.reason }).catch(() => {})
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
        s.pending.clear()
        s.resourceInstance = ++this.resourceInstanceSeq
        s.resourceSnapshot = undefined
        s.resourceSignature = undefined
        s.resourcePending = undefined
        this.library.release(s.stored.id)
        this.notifyResources(s)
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
          const key = this.keyOf(conn.client)
          this.clients.set(key, conn.client)
          void conn.closed.then(() => this.onClientClosed(key))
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
              await this.activate(s, this.sessionConfig(s.stored.model, s.stored.thinking ?? null))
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
          ({ params, client }) => {
            if (!this.store.get(params.sessionId)) throw RequestError.resourceNotFound(params.sessionId)
            // 打开会话的客户端接收后续更新，并接手等待中的审批
            const live = this.sessions.get(params.sessionId)
            if (live) this.touch(live, client)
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
          '_monkeyai/session/resources',
          (p) => p as { sessionId: string },
          async ({ params }) => {
            const session = this.mustSession(params.sessionId)
            if (session.engineActive) this.acceptResourceState(session, await this.engine.listResources(params.sessionId))
            return this.resourceState(session)
          },
        )
        .onRequest(
          '_monkeyai/session/skills',
          (p) => p as { sessionId: string },
          async ({ params }) => {
            const session = this.mustSession(params.sessionId)
            await this.ensureActive(session)
            return this.engine.listSkills(params.sessionId)
          },
        )
        .onRequest(
          '_monkeyai/session/resources/set',
          (p) => p as { sessionId: string; change: ResourcePreferenceChange },
          async ({ params }) => {
            const session = this.mustSession(params.sessionId)
            const preferences = changeResourcePreferences(this.sessionPreferences(session), params.change)
            this.library.validateChange(params.change, session.resourceExpert)
            this.writeState(session, { resourcePreferences: preferences, resourcePreferencesRevision: (session.stored.resourcePreferencesRevision ?? 1) + 1 })
            session.connectorError = undefined
            const updating = this.queueResources(session)
            this.notifyResources(session)
            await updating
            return this.resourceState(session)
          },
        )
        .onRequest(
          '_monkeyai/resources/preferences/set',
          (p) => p as ResourcePreferences,
          async ({ params }) => {
            this.local.setResourcePreferences(params)
            this.broadcast('_monkeyai/config/changed', {})
            return this.configView()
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
            const thinking = validateThinking(model.protocol, params.thinking, model.model, this.configSync?.gateway()?.base_url)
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
                : await this.activate(s, configuration)
              s.engineActive = true
              this.touch(s, client)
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
                await this.activate(s, configuration)
                s.engineActive = true
                s.modelConfigStale = JSON.stringify(configuration.modelConfig) !== JSON.stringify(this.models.runtimeConfig(s.stored.model!, thinking))
              } else {
                thinking = await this.engine.setThinking(s.stored.id, thinking)
              }
              this.touch(s, client)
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
            await this.applyResourceChanges()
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
        .onRequest('_monkeyai/resources/connectors/credentials', (p) => p as { id: string },
          ({ params }) => this.requireCatalog().resourceClient.credentials(params.id))
        .onRequest('_monkeyai/resources/connectors/credentials/get', (p) => p as { id: string; credentialId: string },
          ({ params }) => this.requireCatalog().resourceClient.credential(params.id, params.credentialId))
        .onRequest('_monkeyai/resources/connectors/credentials/create', (p) => p as { id: string; input: CredentialInput },
          ({ params }) => this.resourceMutation(client => client.createCredential(params.id, params.input)))
        .onRequest('_monkeyai/resources/connectors/credentials/update', (p) => p as { id: string; credentialId: string; input: CredentialPatch; etag: string },
          ({ params }) => this.resourceMutation(client => client.updateCredential(params.id, params.credentialId, params.input, params.etag)))
        .onRequest('_monkeyai/resources/connectors/credentials/revoke', (p) => p as { id: string; credentialId: string; etag: string },
          ({ params }) => this.resourceMutation(client => client.revokeCredential(params.id, params.credentialId, params.etag)))
        .onRequest('_monkeyai/resources/connectors/test', (p) => p as { id: string; credentialId?: string },
          ({ params }) => this.resourceMutation(client => client.testConnector(params.id, params.credentialId)))
        .onRequest('_monkeyai/resources/connectors/tools', (p) => p as { id: string; credentialId?: string },
          ({ params }) => this.requireCatalog().resourceClient.tools(params.id, params.credentialId))
        .onRequest('_monkeyai/resources/connectors/authorize', (p) => p as { id: string; name: string; credentialId?: string; etag?: string },
          ({ params }) => this.requireCatalog().resourceClient.authorizeConnector(params.id, params.name, params.credentialId, params.etag))
        .onRequest(
          '_monkeyai/resources/connectors/authorization',
          (p) => p as { id: string },
          ({ params }) => this.requireCatalog().resourceClient.authorization(params.id),
        )
        .onRequest(
          '_monkeyai/config/mcp/set',
          (p) => p as { servers: McpServer[] },
          async ({ params }) => {
            try {
              this.local.setMcp(params.servers ?? [])
            } catch (error) {
              // 拒绝覆盖的原因要让界面看到，不能藏在 Internal error 信封里
              throw new RequestError(-32000, (error as Error).message)
            }
            await this.applyResourceChanges()
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/config/rules/set',
          (p) => p as { content: string },
          async ({ params }) => {
            this.local.setMyRules(String(params.content ?? ''))
            await this.applyResourceChanges()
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
              new Set((this.resources?.serverExperts() ?? []).map(e => e.id)),
            )
            await this.applyResourceChanges()
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/config/skills/import',
          (p) => p as { path: string },
          async ({ params }) => {
            config.importSkill(this.profileDir, params.path)
            await this.applyResourceChanges()
            return this.configView()
          },
        )
        .onRequest(
          '_monkeyai/config/skills/remove',
          (p) => p as { name: string },
          async ({ params }) => {
            config.removeSkill(this.profileDir, params.name)
            await this.applyResourceChanges()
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
    const live: LiveSession = { stored, streamed: '', lastEvent: null, engineActive: false, turn: null, lastCx: null, watchers: new Set(), pending: new Map() }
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
    await this.applyResourceChanges()
    return { result, config: await this.configView() }
  }

  private expertModel(expertId: string): string | undefined {
    const server = this.resources?.serverExperts().find((e) => e.id === expertId)
    const id = server ? server.manifest?.default_model_id : config.getExperts(this.profileDir).find((e) => e.id === expertId)?.default_model
    return id && this.models.runtimeConfig(id) ? id : undefined
  }

  private sessionConfig(id: string | undefined, thinking: ModelThinking | null = null) {
    const modelConfig = id ? this.models.runtimeConfig(id, thinking) : null
    if (!id || !modelConfig) throw RequestError.invalidParams({ reason: 'model_unavailable' })
    return { model: id, modelConfig }
  }

  private async ensureActive(s: LiveSession): Promise<void> {
    const configuration = this.sessionConfig(s.stored.model, s.stored.thinking ?? null)
    await this.ensureEngine()
    await s.configuring
    if (s.engineActive) {
      await this.queueResources(s)
      if (s.resourceError) throw new Error(s.resourceError)
      if (s.modelConfigStale && !s.turn && s.stored.status !== 'running') {
        await this.applySessionConfig(s)
      }
      return
    }
    await this.activate(s, configuration)
    s.modelConfigStale = JSON.stringify(configuration.modelConfig) !== JSON.stringify(this.models.runtimeConfig(s.stored.model!, s.stored.thinking ?? null))
    if (s.modelConfigStale) await this.applySessionConfig(s)
  }

  private connectorProblem(issues: ResourceIssue[]): string | undefined {
    const issue = issues.find(item => item.blocking)
    if (!issue) return
    const name = this.resources?.connectors().find(c => c.id === issue.connector_id)?.name ?? ''
    const messages: Record<string, string> = { credential_selection_required: '请选择本会话使用的凭证', authorization_required: '需要配置或重新授权凭证', missing_connector: '所需工具已不可用', tools_unavailable: '没有可用操作，请在设置中测试此凭证', expert_unavailable: '专家依赖暂不可用' }
    return (name ? name + '：' : '') + (messages[issue.code] ?? '所选资源暂不可用')
  }

  private rememberConnections(s: LiveSession, result: Awaited<ReturnType<ResourceLibrary['resolveConnectors']>>): void {
    s.connectors = result.connectors
    s.connectorIssues = result.issues
    s.connectorError = this.connectorProblem(result.issues)
    const previous = this.sessionPreferences(s)
    if (JSON.stringify(previous.connector_bindings) !== JSON.stringify(result.bindings)) this.writeState(s, {
      resourcePreferences: { ...previous, connector_bindings: result.bindings }, resourcePreferencesRevision: (s.stored.resourcePreferencesRevision ?? 1) + 1,
    })
  }

  private resourceFingerprint(config: EngineResourceConfig): string {
    return createHash('sha256').update(JSON.stringify({ ...config, revision: 0 })).digest('hex')
  }

  private ruleProblem(s: LiveSession): string | undefined {
    if (!s.engineActive) return
    const preferences = this.sessionPreferences(s)
    const failed = s.resourceSnapshot ? this.library.unavailableRules(s.resourceSnapshot, preferences, s.resourceExpert) : this.library.selectedRules(preferences, s.resourceExpert)
    if (failed.length) return '规则尚未生效：' + failed.map(rule => rule.name).join('、') + '。请刷新配置后重试'
  }

  private resourceState(s: LiveSession): SessionResourceState {
    const preferences = this.sessionPreferences(s)
    const expert = s.resourceExpert
    // 本机 MCP 读不出来不阻止会话，但要让界面知道这些服务没有生效
    const localIssues: ResourceIssue[] = this.local.mcpError() ? [{ code: 'local_mcp_unreadable', blocking: false }] : []
    return { sessionId: s.stored.id, instance: s.resourceInstance ?? 0, snapshot: s.resourceSnapshot ?? null, updating: Boolean(s.resourceTask), error: s.resourceError ?? s.connectorError ?? (s.resourceTask ? undefined : this.ruleProblem(s)) ?? null, connectors: s.connectors, connectorIssues: localIssues.length ? [...(s.connectorIssues ?? []), ...localIssues] : s.connectorIssues,
      ...(expert ? { expert: { id: expert.id, name: expert.definition.name, description: expert.definition.description, skills: expert.skills, ruleIds: expert.definition.rule_ids, connectors: expert.definition.connectors, scope: expert.scope, origin: expert.origin, user: expert.user, ownership_type: expert.ownership_type } } : {}),
      preferences, preferencesRevision: s.stored.resourcePreferencesRevision ?? 1 }
  }

  private sessionPreferences(s: LiveSession): ResourcePreferences {
    if (!s.stored.resourcePreferences) this.writeState(s, { resourcePreferences: this.library.capturePreferences(), resourcePreferencesRevision: 1 })
    return s.stored.resourcePreferences!
  }

  private notifyResources(s: LiveSession): void {
    if (!this.closing && this.sessions.get(s.stored.id) === s) this.broadcast('_monkeyai/session/resources/changed', this.resourceState(s))
  }

  private acceptResourceState(s: LiveSession, snapshot: ResourceSnapshot): void {
    if (s.resourceSnapshot && s.resourceSnapshot.state_version >= snapshot.state_version) return
    s.resourceSnapshot = snapshot
    this.library.settled(s.stored.id, snapshot)
    this.notifyResources(s)
  }

  private resourceIds(config: EngineResourceConfig): string[] {
    return [...config.rules, ...config.skills, ...config.experts].filter(r => r.enabled).map(r => r.id)
  }

  private activate(s: LiveSession, configuration: { model: string; modelConfig: EngineModelConfig }): Promise<EngineSession> {
    if (s.activating) return s.activating
    const task = this.activateSession(s, configuration).finally(() => { if (s.activating === task) s.activating = undefined })
    s.activating = task
    return task
  }

  private async activateSession(s: LiveSession, configuration: { model: string; modelConfig: EngineModelConfig }) {
    if (this.closing) throw new Error('Runtime is shutting down')
    this.refreshResources()
    const preferences = this.sessionPreferences(s)
    const expert = this.library.expert(s.stored.expertId)
    s.resourceExpert = expert
    this.library.retain(s.stored.id, this.library.configuration((s.stored.resourceRevision ?? 0) + 1, this.configSync?.key()?.api_key, expert, preferences), expert)
    let resolved: Awaited<ReturnType<ResourceLibrary['resolveConnectors']>>
    try { resolved = await this.library.resolveConnectors(preferences, expert) }
    catch {
      this.library.release(s.stored.id)
      s.connectorError = '连接或所选凭证已不可用，请在工具菜单中重新选择或刷新配置'
      s.connectorIssues = [{ code: 'resolution_failed', blocking: true }]
      this.notifyResources(s)
      throw new Error(s.connectorError)
    }
    if (this.closing || this.sessions.get(s.stored.id) !== s) { this.library.release(s.stored.id); throw new Error('Session closed during activation') }
    this.rememberConnections(s, resolved)
    if (s.connectorError) { this.library.release(s.stored.id); throw new Error(s.connectorError) }
    const resourceConfig = this.library.configuration((s.stored.resourceRevision ?? 0) + 1, this.configSync?.key()?.api_key, expert, preferences, resolved.connectors)
    const instance = s.resourceInstance = ++this.resourceInstanceSeq
    s.resourceSnapshot = undefined
    s.resourcePending = undefined
    this.library.retain(s.stored.id, resourceConfig, expert)
    try {
      const r = await this.engine.createSession({ cwd: s.stored.cwd, resume: s.stored.id, permissionMode: s.stored.mode as PermissionMode, ...configuration, expertId: s.stored.expertId, resourceConfig })
      if (this.closing || this.sessions.get(s.stored.id) !== s || s.resourceInstance !== instance) {
        await this.engine.destroySession(r.sessionId).catch(() => {})
        throw new Error('Session closed during activation')
      }
      s.engineActive = true
      s.resourceExpert = expert
      s.resourceError = undefined
      s.resourceSignature = this.resourceFingerprint(resourceConfig)
      this.writeState(s, { expertId: r.expertId, resourceRevision: resourceConfig.revision, resourceIds: this.resourceIds(resourceConfig) })
      if (r.resources) this.acceptResourceState(s, r.resources)
      await this.queueResources(s)
      if (this.closing || this.sessions.get(s.stored.id) !== s || s.resourceInstance !== instance) throw new Error('Session closed during activation')
      return r
    } catch (error) {
      this.library.release(s.stored.id)
      throw error
    }
  }

  private refreshResources(): void {
    this.library.refresh()
    const owner = this.configSync?.userId
    writeResourceCatalog(this.profileDir, 'models', this.models.list().map(model => ({ ...model, name: model.display_name, ...resourcePresentation(model, owner) })), Boolean(this.configSync && this.configSync.status().version !== null))
    writeResourceCatalog(this.profileDir, 'skills', this.library.skills.map(skill => ({ ...skill, scope: skill.scope!, origin: skill.origin!, available: !skill.error })), !this.resources || this.resources.ready('skills'))
    writeResourceCatalog(this.profileDir, 'experts', this.library.experts.map(expert => ({ ...expert, name: expert.definition.name, description: expert.definition.description, scope: expert.scope!, origin: expert.origin!, available: !expert.error })), !this.resources || this.resources.ready('experts'))
    writeResourceCatalog(this.profileDir, 'rules', this.library.rules.map(rule => ({ ...rule, scope: rule.scope!, origin: rule.origin!, path: ruleFilePath(this.profileDir, rule) })), !this.resources || this.resources.rulesReady())
    writeResourceCatalog(this.profileDir, 'connectors', [
      ...(this.resources?.connectors() ?? []).map(connector => ({ ...connector, ...resourcePresentation(connector, owner) })),
      ...this.local.mcpConfig().map(server => ({ id: 'mcp/' + server.name, name: server.name, scope: 'mine' as const, origin: 'local' as const, path: localMcpFile(this.profileDir) })),
    ], !this.resources || this.resources.ready('connectors'))
  }

  private async applyResourceChanges(): Promise<void> {
    if (this.closing) return
    this.refreshResources()
    this.broadcast('_monkeyai/config/changed', {})
    await Promise.all([...this.sessions.values()].filter(s => s.engineActive).map(s => this.queueResources(s)))
  }

  private resourceAccepted(s: LiveSession, config: EngineResourceConfig): void {
    s.resourceSignature = this.resourceFingerprint(config)
    s.resourcePending = undefined
    s.resourceError = undefined
    this.writeState(s, { resourceRevision: config.revision, resourceIds: this.resourceIds(config) })
  }

  private queueResources(s: LiveSession): Promise<void> {
    if (!s.engineActive || this.closing) return Promise.resolve()
    s.resourceWanted = true
    if (s.resourceTask) return s.resourceTask
    const instance = s.resourceInstance
    const current = () => !this.closing && s.engineActive && s.resourceInstance === instance && this.sessions.get(s.stored.id) === s
    let retryRules = Boolean(this.ruleProblem(s))
    const task = Promise.resolve().then(async () => {
      while (s.resourceWanted && current()) {
        s.resourceWanted = false
        try {
          let config = s.resourcePending
          if (!config) {
            const preferences = structuredClone(this.sessionPreferences(s)), version = s.stored.resourcePreferencesRevision, catalogVersion = this.library.revision
            let resolved: Awaited<ReturnType<ResourceLibrary['resolveConnectors']>>
            try { resolved = await this.library.resolveConnectors(preferences, s.resourceExpert) }
            catch (error) {
              resolved = { connectors: [], issues: [{ code: 'resolution_failed', blocking: true }], bindings: preferences.connector_bindings }
            }
            if (!current()) return
            if (version !== s.stored.resourcePreferencesRevision || catalogVersion !== this.library.revision) { s.resourceWanted = true; continue }
            this.rememberConnections(s, resolved)
            config = this.library.configuration((s.stored.resourceRevision ?? 0) + 1, this.configSync?.key()?.api_key, s.resourceExpert, this.sessionPreferences(s), resolved.connectors)
          }
          const signature = this.resourceFingerprint(config)
          if (signature === s.resourceSignature && !s.resourceError && !retryRules) continue
          retryRules = false
          s.resourcePending = config
          this.library.retain(s.stored.id, config, s.resourceExpert)
          await this.engine.updateResources(s.stored.id, config)
          if (!current()) return
          this.resourceAccepted(s, config)
          s.resourceWanted = true // Recheck edits made while this request was in flight.
          this.acceptResourceState(s, await this.engine.listResources(s.stored.id))
        } catch (error) {
          if (!current()) return
          s.resourceError = (error as Error).message
          const pending = s.resourcePending
          if (pending) {
            try {
              const snapshot = await this.engine.listResources(s.stored.id)
              if (!current()) return
              if (snapshot.revision === pending.revision) {
                this.resourceAccepted(s, pending)
                s.resourceWanted = true
              } else if ((error as { code?: number }).code === -32602) {
                s.resourcePending = undefined
                this.library.discard(s.stored.id, pending.revision)
              }
              this.acceptResourceState(s, snapshot)
            } catch { /* Keep the exact request for an idempotent retry. */ }
          }
        }
      }
    }).finally(() => {
      if (s.resourceTask === task) s.resourceTask = undefined
      this.notifyResources(s)
    })
    s.resourceTask = task
    this.notifyResources(s)
    return task
  }

  /** 会话配置与新输入串行；引擎成功后才提交该会话的设置。 */
  private configureSession<T>(s: LiveSession, operation: () => Promise<T>): Promise<T> {
    const previous = s.configuring ?? Promise.resolve()
    const task = previous.then(async () => {
      await s.activating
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
    if (this.closing) throw new Error('Runtime is shutting down')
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
    this.refreshResources()
    const resourceExpert = this.library.expert(expertId)
    let resourcePreferences = this.library.capturePreferences(resourceExpert)
    if (meta?.resourceChanges !== undefined) {
      if (!Array.isArray(meta.resourceChanges) || meta.resourceChanges.length > 1000) throw RequestError.invalidParams({ reason: 'invalid_resource_choices' })
      for (const change of meta.resourceChanges) {
        resourcePreferences = changeResourcePreferences(resourcePreferences, change)
        this.library.validateChange(change, resourceExpert)
      }
    }
    const preparationId = 'create-' + randomUUID()
    this.library.retain(preparationId, this.library.configuration(1, this.configSync?.key()?.api_key, resourceExpert, resourcePreferences), resourceExpert)
    let activatedId: string | undefined
    try {
      const resolved = await this.library.resolveConnectors(resourcePreferences, resourceExpert)
      const connectionError = this.connectorProblem(resolved.issues)
      if (connectionError) throw new Error(connectionError)
      resourcePreferences = { ...resourcePreferences, connector_bindings: resolved.bindings }
      const resourceConfig = this.library.configuration(1, this.configSync?.key()?.api_key, resourceExpert, resourcePreferences, resolved.connectors)
      this.library.retain(preparationId, resourceConfig, resourceExpert)
      const isDefaultWorkspace = !cwd.trim()
      if (isDefaultWorkspace) {
        const workspaces = join(this.profileDir, 'workspaces')
        mkdirSync(workspaces, { recursive: true, mode: 0o700 })
        cwd = mkdtempSync(join(workspaces, 'chat-'))
      }
      const r = await this.engine.createSession({ cwd, ...configuration, permissionMode: mode, expertId, resourceConfig }).catch((error) => {
        // 只移除本次创建的空目录；如果引擎已写入文件，就保留它们。
        if (isDefaultWorkspace) {
          try {
            rmdirSync(cwd)
          } catch {}
        }
        throw error
      })
      activatedId = r.sessionId
      if (this.closing) throw new Error('Runtime is shutting down')
      if (!isDefaultWorkspace) this.local.setLastWorkspace(cwd)
      const now = new Date().toISOString()
      const stored = this.store.create({
        id: r.sessionId,
        projectId,
        cwd,
        isDefaultWorkspace: isDefaultWorkspace || undefined,
        model: modelId,
        expertId: r.expertId,
        resourceRevision: resourceConfig.revision,
        resourceIds: this.resourceIds(resourceConfig),
        resourcePreferences,
        resourcePreferencesRevision: 1,
        thinking,
        mode,
        status: 'created',
        createdAt: now,
        updatedAt: now,
        context: r.contextWindow ? { used: 0, window: r.contextWindow } : undefined,
      })
      const link = this.link(cx)
      this.sessions.set(stored.id, {
        stored,
        streamed: '',
        lastEvent: null,
        engineActive: true,
        turn: null,
        lastCx: link,
        watchers: new Set([this.keyOf(link)]),
        pending: new Map(),
        modelConfigStale: JSON.stringify(configuration.modelConfig) !== JSON.stringify(this.models.runtimeConfig(modelId!, thinking)),
        resourceExpert,
        connectors: resolved.connectors, connectorIssues: resolved.issues,
        resourceSignature: this.resourceFingerprint(resourceConfig),
        resourceInstance: ++this.resourceInstanceSeq,
      })
      const live = this.sessions.get(stored.id)!
      this.library.retain(stored.id, resourceConfig, resourceExpert)
      if (r.resources) this.acceptResourceState(live, r.resources)
      await this.queueResources(live)
      return {
        sessionId: stored.id,
        modes: this.modeState(mode),
        _meta: { cwd, isDefaultWorkspace, model: modelId, thinking, expertId: r.expertId, contextWindow: r.contextWindow ?? null, ...(projectId ? { projectId } : {}) },
      }
    } catch (error) {
      if (activatedId && !this.sessions.has(activatedId)) {
        await this.engine.destroySession(activatedId).catch(() => {})
        this.library.release(activatedId)
      }
      throw error
    } finally {
      this.library.release(preparationId)
    }
  }

  private async loadSession(id: string, cx: AgentContext): Promise<LoadSessionResponse> {
    const s = this.mustSession(id)
    this.touch(s, cx)
    try { await this.ensureActive(s) }
    catch (error) { if (!s.connectorError) throw error; this.notifyResources(s) }
    // Unavailable credentials do not prevent reading history or choosing another credential.
    // 有界回放；完整历史通过扩展方法的 cursor 分页读取。这条路径不记新事件。
    const page = this.store.page(id, { limit: 100 })
    for (const m of page.messages) {
      const replay = (update: SessionUpdate) =>
        cx.notify(methods.client.session.update, { sessionId: id, update, _meta: { messageId: m.id, messageAt: m.at, eventSeq: page.eventSeq, replay: true } })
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
    s.resourceInstance = ++this.resourceInstanceSeq
    // 等待中的审批以拒绝收尾，引擎那边不会永久挂起
    const pending = [...s.pending.values()]
    s.pending.clear()
    await Promise.allSettled(pending.map((entry) => this.decline(entry)))
    if (s.turn?.preparing) this.finishTurn(s, { sessionId: id, stopReason: 'interrupted' })
    else if (s.turn) await this.engine.cancel(id).catch(() => {})
    if (s.engineActive) await this.engine.destroySession(id).catch(() => {})
    s.engineActive = false
    s.resourceSnapshot = undefined
    s.resourceError = undefined
    this.notifyResources(s)
    if (!s.activating) this.library.release(id)
    if (this.store.hasPending(id)) this.finishTurn(s, { sessionId: id, stopReason: 'interrupted' })
    this.store.release(id)
    this.sessions.delete(id)
    for (const [source, root] of this.sourceSessions) if (root === id) this.sourceSessions.delete(source)
  }

  // ---------- prompt / turn ----------

  private requestedSkill(s: LiveSession, text: string): { name: string; ids: string[] } | undefined {
    const match = /^\s*\/([^\s/\\]+)(?:\s|$)/u.exec(text)
    if (!match) return
    const name = match[1].toLowerCase()
    const fixed = s.resourceExpert?.skills.find(skill => skill.name.toLowerCase() === name)
    if (fixed) {
      if (fixed.invokable === false) throw new Error('此技能不能直接使用：' + fixed.name)
      return { name: fixed.name, ids: [] }
    }
    const candidates = this.library.skills.filter(skill => (skill.commandName ?? skill.name).toLowerCase() === name)
    if (!candidates.length) return
    const preferences = this.sessionPreferences(s)
    const selected = candidates.filter(skill => preferences.enabled[skill.id] === true && !skill.error && skill.invokable !== false)
    if (!selected.length) throw new Error('技能未启用或暂不可用：' + match[1])
    return { name: selected[0].commandName ?? selected[0].name, ids: selected.map(skill => skill.id) }
  }

  /** Resource preparation is asynchronous; an explicit slash must not fall through as ordinary text. */
  private async waitForRequestedSkill(s: LiveSession, text: string, signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + 20_000
    while (true) {
      signal.throwIfAborted()
      const skill = this.requestedSkill(s, text)
      if (!skill) throw new Error('技能已变化，请重新选择')
      const available = await this.engine.listSkills(s.stored.id)
      signal.throwIfAborted()
      const current = this.requestedSkill(s, text)
      if (!current || current.name !== skill.name || JSON.stringify(current.ids) !== JSON.stringify(skill.ids)) continue
      if (available.some(item => item.name.toLowerCase() === skill.name.toLowerCase())) return
      const snapshot = await this.engine.listResources(s.stored.id)
      signal.throwIfAborted()
      const records = snapshot.items.filter(item => item.kind === 'skill' && (skill.ids.includes(item.id) || item.source === 'active_expert' && item.name === skill.name))
      if (records.length && records.every(item => item.status === 'failed' || item.status === 'disabled' || item.reason === 'workflow_internal')) throw new Error('技能暂不可用：' + skill.name)
      if (Date.now() >= deadline) throw new Error('技能仍在准备，请稍后重试：' + skill.name)
      await delay(30, undefined, { signal })
    }
  }

  private async prompt(id: string, blocks: ContentBlock[], cx: AgentContext): Promise<PromptResponse> {
    const s = this.mustSession(id)
    if (s.turn || this.store.hasPending(id)) throw RequestError.invalidRequest('session is busy')
    await this.ensureActive(s)
    if (s.connectorError) throw new Error(s.connectorError)
    this.touch(s, cx)

    const text = blocks
      .map((b) => (b.type === 'text' ? b.text : b.type === 'resource_link' && !b.uri.startsWith('file:') ? `@${b.uri}` : ''))
      .filter(Boolean)
      .join('\n')
    const attachments = blocks
      .filter((b) => b.type === 'resource_link' && b.uri.startsWith('file:'))
      .map((b) => ({ path: fileURLToPath((b as { uri: string }).uri), name: (b as { name: string }).name }))
    if (!text.trim() && !attachments.length) throw RequestError.invalidParams({ reason: 'empty_prompt' })
    if (this.resources && !this.resources.rulesReady()) throw new Error('规则尚未加载，请刷新配置后重试')
    const ruleError = this.ruleProblem(s)
    if (ruleError) throw new Error(ruleError)
    const invocation = this.requestedSkill(s, text)

    if (s.turn || this.store.hasPending(id)) throw RequestError.invalidRequest('session is busy')
    s.streamed = ''

    return new Promise<PromptResponse>((resolve, reject) => {
      const turn: ActiveTurn = { cx: this.link(cx), resolve, reject, preparing: attachments.length || invocation ? new AbortController() : undefined }
      s.turn = turn
      void (async () => {
        const signal = turn.preparing?.signal
        let prepared: Awaited<ReturnType<typeof stageAttachments>> | undefined
        let submitted = false
        try {
          if (attachments.length) prepared = await stageAttachments(s.stored.cwd, attachments, signal!)
          if (s.turn !== turn || signal?.aborted) return
          if (invocation) await this.waitForRequestedSkill(s, text, signal!)
          if (s.resourceTask) await s.resourceTask
          if (s.turn !== turn || signal?.aborted) return
          const resourceError = s.resourceError ?? s.connectorError ?? this.ruleProblem(s)
          if (resourceError) throw new Error(resourceError)
          delete turn.preparing
          submitted = true
          await this.engine.sendMessage(id, prepared ? attachmentMessage(text, prepared.references) : text)
        } finally {
          if (!submitted) await prepared?.discard()
        }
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
    for (const cx of this.targets(s)) void cx.notify('_monkeyai/session/state', { sessionId: s.stored.id, state, finish, eventSeq }).catch(() => {})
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
    // 发给所有打开本会话的在线连接；一个都没有时退到最近连上的客户端
    const targets = this.targets(s)
    if (!targets.length) {
      const fallback = [...this.clients.values()].at(-1)
      if (fallback) targets.push(fallback)
    }
    for (const cx of targets)
      void cx
        .notify(methods.client.session.update, {
          sessionId: s.stored.id,
          update,
          _meta: { eventSeq, messageId, ...(message && message.id === messageId ? { messageAt: message.at } : {}), ...(fileUpdate ? { files: s.stored.files ?? [], ...(message ? { messageFiles: message.files ?? [] } : {}) } : {}) },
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

  // ---------- 客户端连接 ----------

  /** 同一条连接上的每个请求上下文都是新对象；用 SDK 暴露的连接上下文做连接身份 */
  private keyOf(cx: AgentContext): unknown {
    return (cx as unknown as { connectionContext?: unknown }).connectionContext ?? cx
  }

  /** 请求级上下文换成连接级上下文，后者在连接关闭前一直可用 */
  private link(cx: AgentContext): AgentContext {
    return this.clients.get(this.keyOf(cx)) ?? cx
  }

  private alive(cx: AgentContext | null | undefined): cx is AgentContext {
    return Boolean(cx) && this.clients.has(this.keyOf(cx!))
  }

  /** 记录客户端打开了本会话，并把等待中的审批交给它 */
  private touch(s: LiveSession, cx: AgentContext): void {
    const link = this.link(cx)
    s.lastCx = link
    s.watchers.add(this.keyOf(link))
    this.deliver(s)
  }

  /** 打开过本会话且仍在线的连接 */
  private targets(s: LiveSession): AgentContext[] {
    const out: AgentContext[] = []
    for (const key of s.watchers) {
      const cx = this.clients.get(key)
      if (cx) out.push(cx)
      else s.watchers.delete(key)
    }
    return out
  }

  /** 投递目标：本会话最近活跃的连接，其次打开过本会话的，最后任意在线客户端 */
  private pickClient(s: LiveSession): AgentContext | null {
    if (this.alive(s.lastCx)) return s.lastCx
    return this.targets(s).at(-1) ?? [...this.clients.values()].at(-1) ?? null
  }

  /** 连接关闭：清掉所有指向它的引用；它手里的审批改投其它客户端或等待重连 */
  private onClientClosed(key: unknown): void {
    this.clients.delete(key)
    for (const s of this.sessions.values()) {
      s.watchers.delete(key)
      if (s.lastCx && this.keyOf(s.lastCx) === key) s.lastCx = null
      if (s.turn?.cx && this.keyOf(s.turn.cx) === key) s.turn.cx = null
      for (const entry of s.pending.values()) if (entry.target && this.keyOf(entry.target) === key) entry.target = null
      this.deliver(s)
    }
  }

  // ---------- 审批 ----------

  private async onPermission(req: EnginePermissionRequest): Promise<void> {
    const s = this.sessions.get(req.sessionId)
    if (!s) {
      await this.engine.respondPermission(req.requestId, false).catch(() => {})
      return
    }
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
    s.pending.set(req.requestId, { kind: 'permission', requestId: req.requestId, method: methods.client.session.requestPermission, params, target: null })
    this.deliver(s)
  }

  private async onQuestion(req: EngineQuestionRequest): Promise<void> {
    const s = this.sessions.get(req.sessionId)
    if (!s) {
      await this.engine.respondQuestion(req.requestId, [], true).catch(() => {})
      return
    }
    const params = { sessionId: s.stored.id, requestId: req.requestId, questions: req.questions }
    s.pending.set(req.requestId, { kind: 'question', requestId: req.requestId, method: '_monkeyai/session/question', params, target: null })
    this.deliver(s)
  }

  /** 把没有投递目标的审批和提问交给在线客户端；没有就留在队列，等连接打开本会话时再投递 */
  private deliver(s: LiveSession): void {
    for (const entry of s.pending.values()) {
      if (entry.target) continue
      const cx = this.pickClient(s)
      if (!cx) {
        this.log(`session ${s.stored.id}: ${entry.kind} ${entry.requestId} is waiting for a client`)
        return
      }
      entry.target = cx
      void this.dispatch(s, entry, cx)
    }
  }

  private async dispatch(s: LiveSession, entry: PendingInteraction, cx: AgentContext): Promise<void> {
    let result: unknown
    try {
      result = await cx.request(entry.method, entry.params)
    } catch {
      if (s.pending.get(entry.requestId) !== entry || entry.target !== cx) return
      if (!this.alive(cx)) {
        // 连接断开不是用户拒绝：保留请求，交给其它客户端或等待重连
        entry.target = null
        this.deliver(s)
        return
      }
      s.pending.delete(entry.requestId)
      if (this.store.get(s.stored.id)) await this.decline(entry)
      return
    }
    // 引擎已取消、会话已关闭或请求已改投他处：这个回答作废
    if (s.pending.get(entry.requestId) !== entry || entry.target !== cx) return
    s.pending.delete(entry.requestId)
    if (!this.store.get(s.stored.id)) return
    this.store.flush(s.stored.id)
    await this.answer(entry, result)
  }

  private async answer(entry: PendingInteraction, result: unknown): Promise<void> {
    try {
      if (entry.kind === 'permission') {
        const outcome = (result as RequestPermissionResponse).outcome
        if (outcome.outcome === 'cancelled') {
          await this.engine.respondPermission(entry.requestId, false)
          return
        }
        const approved = outcome.optionId === 'allow' || outcome.optionId === 'allow_always'
        await this.engine.respondPermission(entry.requestId, approved, outcome.optionId === 'allow_always')
      } else {
        const r = result as { answers?: EngineAnswer[]; cancelled?: boolean }
        if (r.cancelled || !r.answers?.length) await this.engine.respondQuestion(entry.requestId, [], true)
        else await this.engine.respondQuestion(entry.requestId, r.answers)
      }
    } catch (error) {
      this.log(`could not answer ${entry.kind} ${entry.requestId}: ${(error as Error).message}`)
    }
  }

  /** 以拒绝收尾：客户端出错或会话关闭时，引擎那边不能永久挂起 */
  private async decline(entry: PendingInteraction): Promise<void> {
    const done = entry.kind === 'permission' ? this.engine.respondPermission(entry.requestId, false) : this.engine.respondQuestion(entry.requestId, [], true)
    await done.catch(() => {})
  }

  private async configView() {
    const prefs = this.local.resourcePreferences()
    const serverExpertIds = new Set((this.resources?.serverExperts() ?? []).map(e => e.id))
    return {
      viewRevision: ++this.configViewRevision,
      models: { default_model_id: this.models.defaultId() ?? '', all: this.models.list(), thinking: this.local.modelThinking(), status: this.configSync?.status() ?? null },
      mcp: this.local.mcpConfig().map(server => ({ ...server, scope: 'mine' as const, origin: 'local' as const })),
      mcpError: this.local.mcpError(),
      rules: this.local.myRules(),
      resourcePreferences: prefs,
      resourceSkills: this.library.skills.map(({ path, ...skill }) => skill),
      resourceRules: this.library.rules,
      rulesReady: !this.resources || this.resources.rulesReady(),
      expertSummaries: this.library.experts.filter(e => e.enabled && !e.error).map(e => ({ id: e.id, name: e.definition.name, description: e.definition.description, skills: e.skills, ruleIds: e.definition.rule_ids, connectors: e.definition.connectors, scope: e.scope, origin: e.origin, user: e.user, ownership_type: e.ownership_type })),
      server: {
        rules: this.resources?.serverRules() ?? [],
        skills: this.resources?.serverSkills().map(({ package_dir, ...r }) => ({ ...r, resourceId: serverSkillId(r.id), ready: Boolean(package_dir) })) ?? [],
        experts: (this.resources?.serverExperts() ?? []).map(({ manifest, ...r }) => {
          const compiled = this.library.experts.find(e => e.id === r.id)
          return { ...r, available: Boolean(compiled?.enabled && !compiled.error), issues: compiled?.error ? [...r.issues, compiled.error] : r.issues,
            prompt: manifest?.prompt ?? '', default_model_id: manifest?.default_model_id ?? '', skills: (manifest?.skills ?? []).map(s => s.name) }
        }),
        connectors: (this.resources?.connectors() ?? []).map(c => ({ ...c, runtimeName: connectorName(c.id) })),
      },
      workspace: { additional_directories: this.local.additionalDirectories(), last_workspace: this.local.lastWorkspace() },
      experts: [
        ...(this.resources?.serverExperts() ?? []).flatMap(e => {
          const compiled = this.library.experts.find(c => c.id === e.id)
          if (!compiled?.enabled || compiled.error) return []
          return [{ ...compiled.definition, ownership_type: e.ownership_type, user: e.user, shared_users: e.shared_users, source: 'server' as const }]
        }),
        ...config.getExperts(this.profileDir).filter(e => !serverExpertIds.has(e.id)),
      ],
      expertIssues: Object.fromEntries(this.library.experts.filter(e => e.error).map(e => [e.id, e.error])),
      skills: config.getMySkills(this.profileDir),
      skillsDir: config.skillsDirOf(this.profileDir),
      engineDir: config.engineDirOf(this.profileDir),
    }
  }

  /** Resources update during a turn; model settings are applied when each session is idle. */
  private async applyConfigChange(): Promise<void> {
    if (this.closing) return
    const resources = this.applyResourceChanges()
    this.restartPending = false
    const tasks: Promise<void>[] = []
    for (const s of this.sessions.values()) {
      if (!s.engineActive || !s.stored.model || !this.models.runtimeConfig(s.stored.model)) continue
      s.modelConfigStale = true
      if (s.turn || s.stored.status === 'running') {
        this.restartPending = true
        continue
      }
      tasks.push(this.applySessionConfig(s).catch(error => {
        s.modelConfigStale = true
        this.log('Could not apply model settings: ' + (error as Error).message)
      }))
    }
    await Promise.all([resources, ...tasks])
    this.broadcast('_monkeyai/config/changed', {})
  }

  /** 给所有连着的客户端发一条扩展通知 */
  private broadcast(method: string, params: unknown): void {
    for (const cx of this.clients.values()) void cx.notify(method, params).catch(() => {})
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
    this.closing = true
    this.configSync?.stop()
    // 会话收尾并发进行并设总预算：引擎假死时不能拖过宿主的强杀时限
    await bounded(Promise.allSettled([...this.sessions.keys()].map((id) => this.closeSession(id))), CLOSE_SESSIONS_TIMEOUT_MS)
    this.store.flushAll()
    await this.engine.stop()
  }

  /** 进程即将异常退出时的同步收尾：把内存里的会话元信息落盘 */
  flush(): void {
    this.store.flushAll()
  }
}
