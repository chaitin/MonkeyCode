import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmdirSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  RequestError,
  methods,
  type AgentContext,
  type ContentBlock,
  type LoadSessionResponse,
  type NewSessionResponse,
  type PermissionOption,
  type PromptResponse,
  type SessionModeState,
  type SessionUpdate,
  type StopReason,
} from '@agentclientprotocol/sdk'
import { TOOL_OUTPUT_PREVIEW_CHARS, DESIGN_AGENT_TOOL_ALLOWLIST, DESIGN_CANVAS_TOOLS, type CanvasNodeReference, type DesignHostAction, type DesignHostActionResponse, type DesignResourceRef, type DesignTaskState, type HistoryDirection, type ModelThinking, type ResourcePreferenceChange, type SessionAgent, type SessionCompactResult, type SessionHistoryPage, type SessionInfo, type SessionResourceState, type SessionTaskRequest, type SessionTaskResponse, type StoredToolCall, type ToolOutputResponse, type QueuedAttachment, type QueueInputAttachment, type SessionQueue, type SessionQueueRequest, type SessionQueueResponse, type SessionQueueSnapshot } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { Engine, EngineExchange, EngineEvent, EnginePermissionRequest, EngineQuestionRequest, EngineTurnStopped, PermissionMode, EngineModelConfig, EngineResourceConfig } from '../engines/types.ts'
import { EngineRpcError } from '../engines/ohmyagent/rpc.ts'
import * as config from '../engines/ohmyagent/config.ts'
import { toolTitle, toolKind } from '../engines/ohmyagent/tool-display.ts'
import { compactionOutcome } from '../engines/ohmyagent/compaction.ts'
import { engineErrorReason } from '../engines/ohmyagent/errors.ts'
import type { ConfigSync } from '../sync/config-sync.ts'
import type { ResourceSync } from '../sync/resources.ts'
import type { ResourceLibrary } from '../sync/resource-library.ts'
import type { ModelRegistry } from '../models.ts'
import type { LocalConfig } from '../store/local-config.ts'
import { folderAvailable, type ProjectStore } from '../store/projects.ts'
import { forgetWorkspaceIndex } from '../store/workspace-search.ts'
import type { SessionStore, StoredSession } from '../store/sessions.ts'
import { stopAllTasks, taskOfNotification } from '../store/session-tasks.ts'
import { MEDIA_MCP_TOOLS, type MediaMcpServer } from '../media/media-mcp.ts'
import type { CanvasMcpServer } from './canvas-mcp.ts'
import type { DesignCanvasService } from './design-canvas.ts'
import { BUILTIN_DESIGN_EXPERT_ID } from '../builtin/design-expert-resource.ts'
import { prepareDesignTemplate } from './design-template.ts'

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}
const DESIGN_PRELOAD_TOOLS = [
  ...DESIGN_CANVAS_TOOLS.map(name => `mcp__monkeyai-canvas__${name}`),
  ...MEDIA_MCP_TOOLS.map(name => `mcp__monkeyai-media__${name}`),
]
import { withSlideResearchPreload } from '../engines/ohmyagent/preload.ts'
import { attachmentMessage, discardQueuedAttachments, stageAttachments } from '../store/attachments.ts'

/** ACP 的 invalid_params 把原因码放在 data.reason，message 只是 "Invalid params" 信封。
 * 记进 lastError 的必须是原因码：转录里直接显示这个字符串，留下信封等于什么都没说。 */
function errorReason(error: unknown): string {
  const reason = (error as { data?: { reason?: unknown } } | null)?.data?.reason
  return typeof reason === 'string' ? reason : (error as Error).message
}
import { ApprovalQueue, type PendingInteraction } from './approvals.ts'
import type { ClientRegistry } from './client-registry.ts'
import { compactionUpdate, errorUpdate, previewToolCall, toolCallUpdate, toolOutputMeta, translateEngineEvent, type EngineEventOutcome } from './engine-events.ts'
import { isActive, newLiveSession, setPhase, type ActiveTurn, type LiveSession, type MessageSubmission, type QueueEdit } from './live-session.ts'
import { NEW_SESSION_PREPARATION_MS, SessionResources } from './session-resources.ts'
import { OneShotSessions } from './one-shot.ts'
import { scopeOf, type CapabilityScope, type CapabilitySessions } from '../capabilities/sessions.ts'
import { designSelection, initializeDesignTask, persistDesignStyleDecision, resourceRef, validateProviderResult, type DesignProvider } from './design-task.ts'

// 会话生命周期：新建、恢复、关闭、一轮对话、模型与模式切换，以及引擎事件到客户端的投递。
// 资源协调交给 SessionResources，审批投递交给 ApprovalQueue，连接登记交给 ClientRegistry。

export const MODES: SessionModeState['availableModes'] = [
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

function canvasLayerPrompt(input: { sourcePath: string; replaceNodeId: string; x: number; y: number; width: number; height: number }): string {
  return `你正在执行一次隔离的画布图层分离任务，不要询问用户，也不要输出解释。不要调用 Skill、SkillSearch、Workflow 或其他工具。媒体分层和画布写回工具已经预加载，可以直接调用。\n\n必须严格完成以下步骤：\n1. 使用 Read 查看图片 ${JSON.stringify(input.sourcePath)}。\n2. 识别 1 到 10 个可独立操作的视觉元素，按从底到顶排序。每层必须包含中文 name、可执行的 description、kind（background/object/text/effect）和 0~1 归一化 bounds。优先少而可靠的完整元素，不要把同一物体拆成碎片；普通可编辑文字不要单独做栅格图层。\n3. 调用 mcp__monkeyai-media__media_extract_layers，source_path 必须是 ${JSON.stringify(input.sourcePath)}，并传入完整 layers。不得省略 layers。\n4. 从工具结果中仅保留带 source_path 的成功图层，调用 mcp__monkeyai-canvas__canvas_create_layer_group；将 name 映射为 title，并传入 replace_node_id=${JSON.stringify(input.replaceNodeId)}、x=${input.x}、y=${input.y}、width=${input.width}、height=${input.height}。\n5. 只有 canvas_create_layer_group 成功后任务才算完成；不得只输出文字后结束。任何工具失败都直接结束，不要尝试其他工具。`
}

/** session/new 的 _meta.capabilities：能力 ID → 负载；runtime 只校验形状并原样保存 */
function capabilityPayloads(value: unknown): Record<string, Record<string, unknown>> | undefined {
  if (value === undefined || value === null) return undefined
  const invalid = () => RequestError.invalidParams({ reason: 'invalid_capabilities' })
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid()
  const entries = Object.entries(value)
  if (!entries.length) return undefined
  if (entries.length > 8 || JSON.stringify(value).length > 16_384) throw invalid()
  for (const [id, payload] of entries) if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id) || typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw invalid()
  return structuredClone(value as Record<string, Record<string, unknown>>)
}

/** 会话的模型配置：runtimeConfig 的非空结果，thinking 已归一化 */
type Configuration = { model: string; modelConfig: EngineModelConfig & { thinking: ModelThinking } }

export interface SessionManagerDeps {
  capabilities?: CapabilitySessions
  engine: Engine
  store: SessionStore
  projects: ProjectStore
  library: ResourceLibrary
  models: ModelRegistry
  local: LocalConfig
  configSync: ConfigSync | null
  resources: ResourceSync | null
  profileDir: string
  clients: ClientRegistry
  log(line: string): void
  ensureEngine(): Promise<void>
  closing(): boolean
  designProvider?: DesignProvider
  canvasMcp: CanvasMcpServer
  designCanvas: DesignCanvasService
  mediaMcp: MediaMcpServer
}

export class SessionManager {
  readonly resources: SessionResources
  private readonly oneShots: OneShotSessions
  private readonly deps: SessionManagerDeps
  private readonly approvals: ApprovalQueue
  private readonly sessions = new Map<string, LiveSession>()
  private restartPending = false
  /** 工具小结展示开关。prefs.json 每次读都是一次同步 IO，缓存起来；改设置时由 refreshDisplayPreferences 作废 */
  private toolSummaries?: boolean
  private readonly designTasks = new Map<string, { action: DesignHostAction; promise: Promise<DesignHostActionResponse> }>()

  constructor(deps: SessionManagerDeps) {
    this.deps = deps
    const { engine, store, clients } = deps
    this.approvals = new ApprovalQueue({
      pick: (id) => clients.pick(id),
      alive: (cx) => clients.alive(cx),
      exists: (id) => Boolean(store.get(id)),
      flush: (id) => store.flush(id),
      // 原样转发参数个数：测试替身按实参记录引擎调用
      respondPermission: (...args: Parameters<Engine['respondPermission']>) => engine.respondPermission(...args),
      respondQuestion: (...args: Parameters<Engine['respondQuestion']>) => engine.respondQuestion(...args),
      log: (line) => deps.log(line),
    })
    this.resources = new SessionResources({
      capabilities: deps.capabilities,
      engine,
      library: deps.library,
      local: deps.local,
      models: deps.models,
      resources: deps.resources,
      configSync: deps.configSync,
      profileDir: deps.profileDir,
      closing: () => deps.closing(),
      current: (s) => this.sessions.get(s.stored.id) === s,
      find: (id) => this.sessions.get(id),
      activeSessions: () => [...this.sessions.values()].filter(isActive),
      writeState: (s, state) => this.writeState(s, state),
      broadcast: (method, params) => clients.broadcast(method, params),
      log: line => deps.log(line),
      decorateConfig: (s, resourceConfig) => this.decorateDesignConfig(s.stored.id, s.stored.cwd, s.stored.design, resourceConfig),
      preloadTools: (s, config) => s.stored.design ? (s.stored.design.designType === 'slide_deck' ? withSlideResearchPreload(DESIGN_PRELOAD_TOOLS, config) : DESIGN_PRELOAD_TOOLS) : undefined,
    })
    this.oneShots = new OneShotSessions(engine, line => deps.log(line))
    this.bindEngine()
  }

  // ---------- 查询 ----------

  find(id: string): LiveSession | undefined {
    return this.sessions.get(id)
  }

  ids(): string[] {
    return [...this.sessions.keys()]
  }

  /** 诊断视图：内存里的会话与引擎实例状态 */
  status(): { id: string; status: StoredSession['status']; phase: LiveSession['phase']; engineActive: boolean }[] {
    return [...this.sessions.values()].map((s) => ({ id: s.stored.id, status: s.stored.status, phase: s.phase, engineActive: isActive(s) }))
  }

  hasRunning(): number {
    return [...this.sessions.values()].filter((s) => s.turn || s.submission || s.stored.status === 'running').length
  }

  /** 在独立引擎会话中执行一次画布分层；不写主会话 transcript，完成后立即删除临时会话。 */
  async runCanvasLayerAgent(id: string, input: { sourcePath: string; replaceNodeId: string; x: number; y: number; width: number; height: number }, onProgress: (progress: { stage: 'identifying' | 'generating'; current?: number; total?: number }) => void): Promise<void> {
    const parent = this.must(id)
    const configuration = this.sessionConfig(parent.stored.model, parent.stored.thinking ?? null)
    if (!configuration.modelConfig.supports_images) throw new Error('当前会话模型不支持图片识别，请切换到支持视觉的模型后再分层')
    await this.deps.ensureEngine()
    const media = await this.deps.mediaMcp.operationConfiguration(id, progress => onProgress(progress))
    let temporaryId: string | undefined
    try {
      const resourceConfig: EngineResourceConfig = {
        revision: 1,
        rules: [],
        skills: [],
        experts: [],
        builtin_tools: { whitelist: ['Read'] },
        mcp_config: { servers: [media.config, await this.deps.canvasMcp.configuration(id, ['canvas_create_layer_group'])] },
      }
      const created = await this.deps.engine.createSession({
        cwd: parent.stored.cwd,
        ...configuration,
        permissionMode: 'bypassPermissions',
        resourceConfig,
        preloadTools: [
          'mcp__monkeyai-media__media_extract_layers',
          'mcp__monkeyai-canvas__canvas_create_layer_group',
        ],
      })
      temporaryId = created.sessionId
      onProgress({ stage: 'identifying' })
      let cancelCompletion = () => {}
      const completion = new Promise<EngineTurnStopped>((resolve, reject) => {
        const stopped = (info: EngineTurnStopped) => {
          if (info.sessionId !== temporaryId) return
          cleanup()
          resolve(info)
        }
        const exited = () => { cleanup(); reject(new Error('图层识别 Agent 已意外退出')) }
        const timer = setTimeout(() => { cleanup(); reject(new Error('图层识别 Agent 执行超时')) }, 10 * 60_000)
        const cleanup = () => {
          clearTimeout(timer)
          this.deps.engine.off('turnStopped', stopped)
          this.deps.engine.off('exit', exited)
        }
        cancelCompletion = cleanup
        this.deps.engine.on('turnStopped', stopped)
        this.deps.engine.on('exit', exited)
      })
      try {
        const [, result] = await Promise.all([this.deps.engine.sendMessage(temporaryId, canvasLayerPrompt(input)), completion])
        if (result.stopReason !== 'complete') throw new Error(result.error || `图层识别 Agent 未正常完成（${result.stopReason}）`)
      } finally {
        cancelCompletion()
      }
    } finally {
      media.release()
      if (temporaryId) {
        const deleted = await this.deps.engine.deleteSession(temporaryId).catch(() => false)
        if (!deleted) await this.deps.engine.destroySession(temporaryId).catch(() => {})
      }
    }
  }

  modeState(mode: string): SessionModeState {
    return { currentModeId: mode, availableModes: MODES }
  }

  /** 服务名属于哪项能力 */
  private capabilityOf(server: string): string | undefined {
    return this.deps.capabilities?.capabilityOf(server)
  }

  /** 连接断开时由注册表回调：它手里的审批改投他处 */
  onClientClosed(): void {
    this.oneShots.releaseOrphans(cx => this.deps.clients.alive(cx))
    this.approvals.retarget()
    for (const s of this.sessions.values()) {
      const abandoned = [...(s.queueEdits ?? [])].filter(([, edit]) => edit.owner && !this.deps.clients.alive(edit.owner))
      if (!abandoned.length) continue
      try {
        // 先持久化暂停，再释放断线编辑，避免旧版本在无人编辑时悄悄发出。
        this.pauseQueue(s, true)
        for (const [id, edit] of abandoned) {
          if (edit.saving) delete edit.owner
          else s.queueEdits!.delete(id)
        }
        this.deps.store.setState(s.stored.id, {})
        this.notifyQueue(s)
      } catch (error) { this.deps.log('queue editor disconnected: ' + String(error)) }
    }
  }

  /** 客户端打开会话（分页读历史）：接收后续更新并接手等待中的审批 */
  touch(id: string, cx: AgentContext): void {
    const live = this.sessions.get(id)
    if (live) this.watch(live, cx)
  }

  private watch(s: LiveSession, cx: AgentContext): void {
    this.deps.clients.watch(s.stored.id, cx)
    this.approvals.deliver(s.stored.id)
  }

  private must(id: string): LiveSession {
    const s = this.sessions.get(id) ?? this.rehydrate(id)
    if (!s) throw RequestError.resourceNotFound(id)
    return s
  }

  private rehydrate(id: string): LiveSession | null {
    const stored = this.deps.store.get(id)
    if (!stored) return null
    const live = newLiveSession(stored)
    this.sessions.set(id, live)
    return live
  }

  /** 某个会话发起的子代理会话（内存里的） */
  private children(id: string): LiveSession[] {
    return [...this.sessions.values()].filter((s) => s.stored.parent?.sessionId === id)
  }

  // ---------- 引擎事件 ----------

  private bindEngine(): void {
    const { engine, store } = this.deps
    engine.on('message', (exchange) => this.onEngineMessage(exchange))
    engine.on('event', (ev) => this.onEngineEvent(ev))
    engine.on('permission', (req) => void this.onPermission(req))
    engine.on('question', (req) => void this.onQuestion(req))
    engine.on('requestCancelled', (info) => {
      // 引擎那边的审批/提问已作废（轮次取消或超时），让 UI 把卡片收掉
      if (!this.sessions.has(info.sessionId)) return
      this.notifyRequestClosed(info.sessionId, info.requestId, this.approvals.cancel(info.sessionId, info.requestId), info.reason)
    })
    engine.on('turnStarted', ({ sessionId }) => {
      const s = this.sessions.get(sessionId)
      if (!s) return
      if (s.phase === 'ready') setPhase(s, 'running')
      // 引擎在运行时没有激活的实例上起了一轮：两边的状态已经分叉，下一次激活会撞上引擎里的这个实例
      else if (s.phase !== 'running') this.deps.log(`session ${sessionId}: engine started a turn while the runtime phase is ${s.phase}`)
      this.setStatus(s, 'running')
    })
    engine.on('turnStopped', (info) => {
      const s = this.sessions.get(info.sessionId)
      if (s) this.finishTurn(s, info)
    })
    engine.on('exit', () => {
      this.deps.capabilities?.reset()
      // 本地和解：运行中的会话标为中断，挂起的 prompt 结束；引擎里的后台命令和子代理也都没了
      for (const s of this.sessions.values()) {
        if (s.phase === 'closing') continue
        this.pauseQueue(s)
        s.submission?.abort.abort()
        setPhase(s, 'created')
        this.approvals.clear(s.stored.id)
        this.resources.onEngineExit(s)
        if (stopAllTasks(s.stored, Date.now())) this.writeState(s, { tasks: s.stored.tasks })
        if (s.turn || store.hasPending(s.stored.id) || s.stored.status === 'running') {
          this.finishTurn(s, { sessionId: s.stored.id, stopReason: 'interrupted' })
        }
      }
    })
  }

  /** 展示偏好改了：下次用到时重新读盘 */
  refreshDisplayPreferences(): void {
    this.toolSummaries = undefined
  }

  private showToolSummaries(): boolean {
    this.toolSummaries ??= this.deps.local.displayPreferences().tool_summaries
    return this.toolSummaries
  }

  /**
   * 发给客户端的工具卡：输出截断，关掉展示开关时连带摘掉批次小结。
   * 投影一律照记，所以这里只是不给看——开关再打开，历史依旧完整。
   */
  private clientTool(tool: StoredToolCall): StoredToolCall {
    const preview = previewToolCall(tool)
    if (preview.summary === undefined || this.showToolSummaries()) return preview
    const stripped = { ...preview }
    delete stripped.summary
    return stripped
  }

  /**
   * 引擎的工具摘要。两者都不走 session/update：进度条是瞬态可覆盖的，批次小结要补挂到已发出的工具卡上，
   * 而 ACP 的更新流是只增不改的。只发给打开了本会话的连接——子会话的进度不能兜底塞给主会话的客户端。
   */
  private notifyToolSummary(s: LiveSession, outcome: EngineEventOutcome): void {
    if (!this.showToolSummaries()) return
    const sessionId = s.stored.id
    for (const cx of this.deps.clients.targets(sessionId)) {
      if (outcome.progress) void cx.notify(M.sessionToolProgress.name, { sessionId, ...outcome.progress }).catch(() => {})
      if (outcome.toolSummary) void cx.notify(M.sessionToolSummary.name, { sessionId, ...outcome.toolSummary }).catch(() => {})
    }
  }

  /** 审批或提问不再需要用户回答（引擎撤回或运行时代答）：让客户端收掉卡片；审批附带工具调用 ID，客户端按它匹配卡片 */
  private notifyRequestClosed(sessionId: string, requestId: string, entry: PendingInteraction | undefined, reason: string): void {
    const toolCallId = entry?.kind === 'permission' ? (entry.params as { toolCall: { toolCallId: string } }).toolCall.toolCallId : undefined
    for (const cx of this.deps.clients.targets(sessionId)) void cx.notify(M.sessionRequestCancelled.name, { sessionId, requestId, ...(toolCallId ? { toolCallId } : {}), reason }).catch(() => {})
  }

  /** 引擎将被重启：内存里的实例全部作废，下次使用时重新激活 */
  resetForRestart(): void {
    for (const s of this.sessions.values()) if (s.phase !== 'closing') {
      this.pauseQueue(s)
      setPhase(s, 'created')
    }
  }

  private onEngineMessage(exchange: EngineExchange): void {
    const params = exchange.message.params
    const parent = typeof params?.parent_session_id === 'string' ? params.parent_session_id : undefined
    // 子代理的事件带 parent_session_id，session_id 是它自己的：第一条到达时建立子会话，之后记在子会话自己的日志里
    const s = this.sessions.get(exchange.sessionId) ?? (parent && parent !== exchange.sessionId ? this.adoptChild(exchange.sessionId, parent, params!) : undefined)
    if (!s) return
    // 已结束的子会话再收到事件就是被 SendMessage 唤醒了：先回到运行中，新一轮才会累积成一条记录而不是零散片段；
    // 子事件可能早于父会话的 SendMessage 结果到达，也可能不以 user_message 开头
    if (s.stored.parent && s.stored.status !== 'running' && exchange.message.method === 'event/stream') this.writeState(s, { status: 'running' })
    const data = params?.data as { source?: string; message?: string } | undefined
    const queueMessageId = exchange.direction === 'out' && exchange.message.method === 'session/sendMessage'
      ? s.submission?.id
      : exchange.message.method === 'event/stream' && params?.type === 'user_message' && data?.source === 'steer'
        ? this.deps.store.queue(s.stored.id).messages.filter(message => message.steer && attachmentMessage(message.text, message.attachments) === data.message).sort((a, b) => a.steer!.order - b.steer!.order)[0]?.id
        : undefined
    s.lastEvent = this.deps.store.record(s.stored.id, { direction: exchange.direction, message: exchange.message, requestMethod: exchange.requestMethod, queueMessageId })
    // 队列项可以重试；用本次出站记录（或 busy 竞争后的 ACK）建立当前消息关联。
    if ((exchange.message.method ?? exchange.requestMethod) === 'session/sendMessage' && !exchange.message.error && s.submission?.id) {
      const message = this.deps.store.userMessage(s.stored.id)
      if (message?.queueMessageId === s.submission.id && message.id !== s.submission.messageId) {
        s.submission.messageId = message.id
        this.notifyQueue(s)
      }
    }
    if (s.lastEvent.messageOrigins) {
      for (const cx of this.deps.clients.targets(s.stored.id)) void cx.notify(M.sessionState.name, { sessionId: s.stored.id, state: {}, finish: false, eventSeq: s.lastEvent.eventSeq, messageOrigins: s.lastEvent.messageOrigins }).catch(() => {})
    }
    // 在处理 ACK 的同一个事件中回显和出队，不能等 Promise 续体：同一批 stdout 里可能紧跟模型输出甚至轮次结束。
    if (exchange.sessionId === s.stored.id && exchange.direction === 'in' && exchange.requestMethod === 'session/sendMessage' && !exchange.message.error) this.notifyUser(s, s.submission?.id)
  }

  /**
   * 子代理成为会话：用引擎给的子会话 id 建一条会话记录，挂在父会话和发起它的 Agent 调用下，
   * 之后它的事件走和普通会话一样的投影。引擎不持久化子会话，重启后无法恢复，只能看记录。
   */
  private adoptChild(id: string, parentId: string, params: Record<string, unknown>): LiveSession | undefined {
    const parent = this.sessions.get(parentId)
    if (!parent || parent.phase === 'closing') return undefined
    const { store } = this.deps
    const toolCallId = typeof params.parent_tool_call_id === 'string' ? params.parent_tool_call_id : ''
    let stored: SessionInfo | null
    try {
      stored = store.get(id)
    } catch {
      return undefined
    }
    if (!stored) {
      const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
      const agent: SessionAgent = { type: text(params.parent_agent_type), name: text(params.parent_name), description: text(params.parent_description) }
      const now = new Date().toISOString()
      stored = store.create({
        id,
        projectId: parent.stored.projectId,
        cwd: parent.stored.cwd,
        isDefaultWorkspace: parent.stored.isDefaultWorkspace,
        title: agent.description ?? agent.name ?? agent.type ?? parent.stored.title,
        titleSource: 'agent',
        parent: { sessionId: parentId, toolCallId },
        agent,
        model: parent.stored.model,
        thinking: parent.stored.thinking ?? null,
        mode: parent.stored.mode,
        status: 'running',
        createdAt: now,
        updatedAt: now,
      })
    }
    const live = newLiveSession(stored)
    this.sessions.set(id, live)
    // 父会话里对应的子代理任务记下子会话 id，工具卡和任务面板由此找到它
    const task = parent.stored.tasks?.find((item) => item.type === 'agent' && item.toolCallId === toolCallId)
    if (task && task.sessionId !== id) {
      task.sessionId = id
      this.writeState(parent, { tasks: parent.stored.tasks })
    }
    // 向所有客户端宣告新会话：侧栏不列它，父会话的任务面板和工具卡要知道它存在
    const { id: _id, parent: link, agent, cwd, projectId, isDefaultWorkspace, title, status, updatedAt } = stored
    this.deps.clients.broadcast(M.sessionState.name, { sessionId: id, state: { cwd, projectId, isDefaultWorkspace, title, status, updatedAt, parent: link, agent }, finish: false, eventSeq: store.sequence(id) })
    return live
  }

  /** 子会话结束：结果或任务通知到达父会话时由父会话收尾，引擎不会给子会话发 turn/stopped */
  private finishChild(child: LiveSession, status: 'idle' | 'error' | 'interrupted', error?: string): void {
    if (child.stored.status !== 'running' && !this.deps.store.hasPending(child.stored.id)) return
    this.writeState(child, { status, ...(status === 'error' ? { lastError: error ?? 'sub-agent failed' } : {}) }, true)
    child.streamed = ''
    this.deps.store.flush(child.stored.id)
  }

  /** 父会话的任务相关事件：任务列表已由投影更新，这里广播并给子会话收尾 */
  private trackTasks(s: LiveSession, ev: EngineEvent): void {
    const data = (ev.data ?? {}) as Record<string, unknown>
    const tasks = s.stored.tasks
    if (!tasks?.length) return
    let task = undefined
    switch (ev.type) {
      case 'tool_call':
        if (data.name !== 'Agent') return
        break
      case 'tool_result':
      case 'agent_result':
        task = tasks.find((item) => item.toolCallId === ev.tool_call_id || Boolean(item.lastToolCallId) && item.lastToolCallId === ev.tool_call_id)
        if (!task) return
        break
      case 'task_notification':
        task = taskOfNotification(s.stored, data)
        if (!task) return
        break
      default:
        return
    }
    if (task?.type === 'agent' && task.sessionId) {
      const child = this.sessions.get(task.sessionId)
      if (child && task.status !== 'running') this.finishChild(child, task.status === 'error' ? 'error' : task.status === 'stopped' ? 'interrupted' : 'idle', typeof data.content === 'string' && task.status === 'error' ? data.content : undefined)
      else if (child && task.lastToolCallId && task.lastToolCallId === ev.tool_call_id) {
        // 子事件可能早于 SendMessage 的结果到达；无论是否已在投影里变成 running，都要通知观察者。
        this.writeState(child, { status: 'running', lastError: undefined })
      }
    }
    this.writeState(s, { tasks })
  }

  private onEngineEvent(ev: EngineEvent): void {
    const s = this.sessions.get(ev.session_id)
    if (!s) return
    const child = Boolean(s.stored.parent)
    if (ev.type === 'compaction') s.compaction = compactionOutcome(ev.data ?? {}) ?? s.compaction
    if (ev.type === 'user_message') {
      const queue = this.deps.store.queue(s.stored.id)
      const id = ev.data?.source === 'steer'
        ? queue.messages.filter(message => message.steer && attachmentMessage(message.text, message.attachments, message.canvasNodes) === ev.data?.message).sort((a, b) => a.steer!.order - b.steer!.order)[0]?.id
        : s.submission?.steer ? undefined : s.submission?.id
      this.notifyUser(s, id)
      return
    }
    const outcome = translateEngineEvent(ev, { id: s.stored.id, get streamed() { return s.streamed }, set streamed(value: string) { s.streamed = value }, title: s.stored.title, titleSource: s.stored.titleSource, updatedAt: s.stored.updatedAt }, (toolCallId) => this.deps.store.pendingTool(s.stored.id, toolCallId))
    if (outcome.unhandled) this.deps.log(`unhandled engine event: ${outcome.unhandled}`)
    if (outcome.lastError !== undefined) {
      s.errorReason = outcome.lastErrorInTranscript ? outcome.lastError : undefined
      this.writeState(s, { lastError: outcome.lastError, lastErrorInTranscript: Boolean(outcome.lastErrorInTranscript) })
    }
    if (outcome.progress || outcome.toolSummary) this.notifyToolSummary(s, outcome)
    for (const update of outcome.updates) this.notifyClient(s, update, outcome.toolOutput, !child)
    // 子会话再派子代理时它自己也是父会话
    this.trackTasks(s, ev)
  }

  private updateTargets(s: LiveSession, fallback = true): AgentContext[] {
    const { clients } = this.deps
    const targets = clients.targets(s.stored.id)
    if (!targets.length && fallback) {
      const latest = clients.latest()
      if (latest) targets.push(latest)
    }
    return targets
  }

  private notifyClient(s: LiveSession, update: SessionUpdate, extra?: Record<string, unknown>, fallback = true, targets = this.updateTargets(s, fallback)): void {
    const { store, log } = this.deps
    const eventSeq = s.lastEvent?.eventSeq ?? store.sequence(s.stored.id)
    const updateIndex = s.lastUpdate?.eventSeq === eventSeq ? s.lastUpdate.updateIndex + 1 : 0
    s.lastUpdate = { eventSeq, updateIndex }
    const message = store.activeMessage(s.stored.id)
    const messageId = s.lastEvent?.messageId ?? message?.id
    const fileUpdate = update.sessionUpdate === 'tool_call_update' && update.status === 'completed' && ['Write', 'Edit', 'NotebookEdit', 'apply_patch'].includes(update.name ?? '')
    // 发给所有打开本会话的在线连接；一个都没有时退到最近连上的客户端（子会话没人看就不发，别把它的流塞给主会话的客户端）
    for (const cx of targets)
      void cx
        .notify(methods.client.session.update, {
          sessionId: s.stored.id,
          update,
          _meta: { eventSeq, updateIndex, messageId, ...(message && message.id === messageId ? { messageAt: message.at, ...(message.origin ? { messageOrigin: message.origin } : {}) } : {}), ...(fileUpdate ? { files: s.stored.files ?? [], ...(message ? { messageFiles: message.files ?? [] } : {}) } : {}), ...extra },
        })
        .catch((err: Error) => log('notify failed: ' + err.message))
    if (!s.turn && s.lastEvent?.finished) {
      s.lastEvent.finished = false
      this.writeState(s, { status: s.stored.status }, true)
    }
  }

  private async onPermission(req: EnginePermissionRequest): Promise<void> {
    const s = this.sessions.get(req.sessionId)
    if (!s) {
      await this.deps.engine.respondPermission(req.requestId, false).catch(() => {})
      return
    }
    const existing = req.toolCallId ? this.deps.store.pendingTool(s.stored.id, req.toolCallId) : undefined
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
    this.approvals.enqueue(s.stored.id, { kind: 'permission', requestId: req.requestId, method: methods.client.session.requestPermission, params })
  }

  private async onQuestion(req: EngineQuestionRequest): Promise<void> {
    const s = this.sessions.get(req.sessionId)
    if (!s) {
      await this.deps.engine.respondQuestion(req.requestId, [], true).catch(() => {})
      return
    }
    const params = { sessionId: s.stored.id, requestId: req.requestId, questions: req.questions }
    this.approvals.enqueue(s.stored.id, { kind: 'question', requestId: req.requestId, method: M.sessionQuestion.name, params })
  }

  // ---------- 状态落盘与通知 ----------

  private notifyUser(s: LiveSession, queueMessageId?: string): void {
    const message = this.deps.store.userMessage(s.stored.id)
    if (!message || s.announcedUserId === message.id) return
    queueMessageId = message.queueMessageId ?? queueMessageId
    s.announcedUserId = message.id
    s.streamed = ''
    const targets = this.updateTargets(s, !s.stored.parent)
    const legacy = targets.filter(cx => !this.deps.clients.messageSnapshots(cx))
    const snapshot = { sessionId: s.stored.id, message: structuredClone(message), eventSeq: this.deps.store.sequence(s.stored.id) }
    for (const cx of targets.filter(cx => this.deps.clients.messageSnapshots(cx))) {
      void cx.notify(M.sessionMessage.name, snapshot).catch((err: Error) => this.deps.log('notify failed: ' + err.message))
    }
    const messageCanvasNodes = message.parts.flatMap(part => part.type === 'canvas_node' ? [part] : [])
    for (const part of legacy.length ? message.parts : []) {
      if (part.type !== 'text' && part.type !== 'file') continue
      const content = part.type === 'text' ? { type: 'text' as const, text: part.text } : { type: 'resource_link' as const, uri: part.uri, name: part.name }
      this.notifyClient(s, { sessionUpdate: 'user_message_chunk', content }, { messageId: message.id, messageAt: message.at, messageCanvasNodes, ...(message.origin ? { messageOrigin: message.origin } : {}), ...(queueMessageId ? { queueMessageId } : {}) }, false, legacy)
    }
    // 先让同一条消息进入历史投影，再移除提交占位，避免确认过程中短暂消失。
    if (queueMessageId) {
      const queue = this.deps.store.queue(s.stored.id)
      this.saveQueue(s, { ...queue, messages: queue.messages.filter(item => item.id !== queueMessageId), ...(queue.dispatchingId === queueMessageId ? { dispatchingId: undefined } : {}) })
    }

  }

  writeState(s: LiveSession, state: Partial<StoredSession>, finish = false): void {
    const eventSeq = this.deps.store.setState(s.stored.id, state, finish)
    // Task projection mutates its arrays later. A queued notification must keep
    // the values belonging to its eventSeq, including for in-process clients.
    const snapshot = structuredClone(state)
    let queue: SessionQueue | undefined
    if (finish) {
      try { queue = this.deps.store.queue(s.stored.id) }
      catch (error) { this.deps.log('queue read: ' + String(error)) }
    }
    const next = queue?.messages.find(message => message.id !== s.submission?.id)
    for (const cx of this.deps.clients.targets(s.stored.id)) void cx.notify(M.sessionState.name, { sessionId: s.stored.id, state: snapshot, finish, eventSeq, ...(queue ? { queueContinues: !queue.paused && Boolean(next && !next.steer && !s.queueEdits?.has(next.id)) } : {}) }).catch(() => {})
  }

  private setStatus(s: LiveSession, status: StoredSession['status']): void {
    this.writeState(s, { status })
  }

  // ---------- 模型配置 ----------

  /** 只在新建会话或切换模型成功后记住选择；偏好写入失败不影响已生效的操作。 */
  private rememberModel(model: string | undefined): void {
    if (!model) return
    try {
      if (this.deps.local.defaultModel() === model) return
      this.deps.local.setDefaultModel(model)
      this.deps.clients.broadcast(M.configChanged.name, {})
    } catch (error) {
      this.deps.log('remember model: ' + String(error))
    }
  }

  private expertModel(expertId: string): string | undefined {
    const server = this.deps.resources?.serverExperts().find((e) => e.id === expertId)
    const id = server ? server.manifest?.default_model_id : config.getExperts(this.deps.profileDir).find((e) => e.id === expertId)?.default_model
    return id && this.deps.models.runtimeConfig(id) ? id : undefined
  }

  private sessionConfig(id: string | undefined, thinking: ModelThinking | null = null): Configuration {
    const modelConfig = id ? this.deps.models.runtimeConfig(id, thinking) : null
    if (!id || !modelConfig) throw RequestError.invalidParams({ reason: 'model_unavailable' })
    return { model: id, modelConfig }
  }

  private stale(s: LiveSession, configuration: Configuration, thinking: ModelThinking | null): boolean {
    return JSON.stringify(configuration.modelConfig) !== JSON.stringify(this.deps.models.runtimeConfig(configuration.model, thinking))
  }

  private async ensureActive(s: LiveSession): Promise<void> {
    // 工作目录只在新建会话时校验过一次，之后文件夹随时会被改名或删掉。这里每次都复核：
    // 引擎 resume 不校验 cwd，放过去只会让会话照常启动，直到第一次读写文件或跑命令才以 ENOENT 爆出来。
    await this.checkWorkspace(s)
    const configuration = this.sessionConfig(s.stored.model, s.stored.thinking ?? null)
    await this.deps.ensureEngine()
    await s.configuring
    if (isActive(s)) {
      await this.resources.queue(s)
      if (s.resourceError) throw new Error(s.resourceError)
      if (s.modelConfigStale && !s.turn && s.stored.status !== 'running') {
        await this.applySessionConfig(s)
      }
      return
    }
    await this.resources.activate(s, configuration)
    s.modelConfigStale = this.stale(s, configuration, s.stored.thinking ?? null)
    if (s.modelConfigStale) await this.applySessionConfig(s)
  }

  /** 工作目录还在不在。记在会话上，好让只读历史的路径认出这种失败并放行。 */
  private async checkWorkspace(s: LiveSession): Promise<void> {
    if (folderAvailable(s.stored.cwd)) {
      s.workspaceError = undefined
      return
    }
    // 项目被指到了新文件夹：会话跟着搬，而不是留在旧路径上失效。项目的身份是 id，路径只是它当前指向哪里，
    // 所以不需要迁移已有数据 —— 每个会话在下次真正要用工作目录时自己接上，接完就落盘。
    const project = s.stored.projectId ? this.deps.projects.get(s.stored.projectId) : undefined
    // 一轮还在跑的时候不动它：那一轮的目录已经没了，注定要失败，重建实例只会让失败更难看。
    // 此时 stored.cwd 保持不变，不留下"记录已经搬走、引擎还在旧目录"的中间状态，等空闲后下一次再接。
    if (project && project.cwd !== s.stored.cwd && folderAvailable(project.cwd) && !s.turn && s.stored.status !== 'running') {
      s.stored.cwd = project.cwd
      this.writeState(s, { cwd: project.cwd })
      // 引擎里那个实例还绑着旧目录，作废掉；后面的 ensureActive 会带上新 cwd 重新 resume
      if (isActive(s)) {
        await this.deps.engine.destroySession(s.stored.id).catch(() => {})
        setPhase(s, 'created')
      }
      s.workspaceError = undefined
      return
    }
    const reason = project ? 'project_folder_missing' : 'workspace_missing'
    s.workspaceError = reason
    throw RequestError.invalidParams({ reason, cwd: s.stored.cwd })
  }

  /** 会话配置与新输入串行；引擎成功后才提交该会话的设置。whileRunning：引擎支持轮次进行中应用的设置（目前只有权限模式），不用等会话空闲 */
  private configureSession<T>(s: LiveSession, operation: () => Promise<T>, whileRunning = false): Promise<T> {
    const previous = s.configuring ?? Promise.resolve()
    const task = previous.then(async () => {
      await s.activating
      if (this.sessions.get(s.stored.id) !== s) throw RequestError.resourceNotFound(s.stored.id)
      if (!whileRunning && (s.turn || s.stored.status === 'running' || this.deps.store.hasPending(s.stored.id))) throw RequestError.invalidParams({ reason: 'session_running' })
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
    while (isActive(s) && s.modelConfigStale) {
      if (s.configuring) {
        await s.configuring
        continue
      }
      await this.configureSession(s, async () => {
        const configuration = this.sessionConfig(s.stored.model, s.stored.thinking ?? null)
        await this.deps.engine.switchModel(s.stored.id, configuration.model, configuration.modelConfig)
        await this.syncCapabilityModel(s, Boolean(configuration.modelConfig.supports_images))
        s.modelConfigStale = this.stale(s, configuration, s.stored.thinking ?? null)
      })
    }
  }

  private async syncCapabilityModel(s: LiveSession, supportsImages: boolean): Promise<void> {
    s.capabilitySupportsImages = supportsImages
    if (!this.deps.capabilities) return
    try { await this.deps.capabilities.model(s.stored.id, supportsImages) }
    catch (error) {
      this.deps.log('capability model synchronization failed: ' + String(error))
      await this.deps.capabilities.stop(s.stored.id).catch(() => {})
    }
  }

  /** 资源在轮次进行中也可更新；模型设置在各会话空闲时应用 */
  async applyConfigChange(): Promise<void> {
    if (this.deps.closing()) return
    const resources = this.resources.apply()
    this.restartPending = false
    const tasks: Promise<void>[] = []
    for (const s of this.sessions.values()) {
      if (!isActive(s) || !s.stored.model || !this.deps.models.runtimeConfig(s.stored.model)) continue
      s.modelConfigStale = true
      if (s.turn || s.stored.status === 'running') {
        this.restartPending = true
        continue
      }
      tasks.push(this.applySessionConfig(s).catch(error => {
        s.modelConfigStale = true
        this.deps.log('Could not apply model settings: ' + (error as Error).message)
      }))
    }
    await Promise.all([resources, ...tasks])
    this.deps.clients.broadcast(M.configChanged.name, {})
  }

  /** 引擎支持轮次进行中切换权限模式，对后续工具调用立即生效，所以不等会话空闲；切到免审批时把还在等用户点的审批一并放行 */
  async setMode(id: string, modeId: string, client: AgentContext): Promise<void> {
    const s = this.must(id)
    return this.configureSession(s, async () => {
      if (!MODES.some((mode) => mode.id === modeId)) throw RequestError.invalidParams({ reason: 'unknown_permission_mode' })
      await this.deps.ensureEngine()
      if (!isActive(s)) await this.resources.activate(s, this.sessionConfig(s.stored.model, s.stored.thinking ?? null))
      const wasStopped = this.deps.capabilities?.stopped(s.stored.id) ?? false
      await this.deps.capabilities?.stop(s.stored.id)
      let mode: PermissionMode
      try {
        mode = await this.deps.engine.switchMode(s.stored.id, modeId as PermissionMode)
      } catch (error) {
        if (!wasStopped) await this.deps.capabilities?.resume(s.stored.id).catch(() => {})
        throw error
      }
      // 能力同步失败不能谎报已经切换成功的引擎权限模式：让能力保持停止，如实发布
      try {
        await this.deps.capabilities?.mode(s.stored.id, mode)
        if (!wasStopped) await this.deps.capabilities?.resume(s.stored.id)
      } catch (error) { this.deps.log('capability mode synchronization failed: ' + String(error)) }
      const update: SessionUpdate = { sessionUpdate: 'current_mode_update', currentModeId: mode }
      const eventSeq = this.deps.store.setState(s.stored.id, { mode })
      await client.notify(methods.client.session.update, { sessionId: s.stored.id, update, _meta: { eventSeq } })
      if (mode !== 'bypassPermissions') return
      for (const entry of await this.approvals.approvePermissions(s.stored.id)) this.notifyRequestClosed(s.stored.id, entry.requestId, entry, 'approved')
    }, true)
  }

  /** 给会话换模型：内联新配置，引擎不用重启。thinking 未给出时用该模型记住的深度。 */
  setModel(id: string, model: string, thinking: ModelThinking | null | undefined, client: AgentContext): Promise<{ model: string | undefined; thinking: ModelThinking; contextWindow: number | null }> {
    const s = this.must(id)
    return this.configureSession(s, async () => {
      const configuration = this.sessionConfig(model, thinking !== undefined ? thinking : (this.deps.local.modelThinking()[model] ?? null))
      const selected = configuration.modelConfig.thinking
      await this.deps.ensureEngine()
      const r = isActive(s)
        ? await this.deps.engine.switchModel(s.stored.id, model, configuration.modelConfig)
        : await this.resources.activate(s, configuration)
      this.watch(s, client)
      this.writeState(s, { model, thinking: selected, ...(r.contextWindow ? { context: { used: s.stored.context?.used ?? 0, window: r.contextWindow } } : {}) })
      s.modelConfigStale = this.stale(s, configuration, selected)
      await this.syncCapabilityModel(s, Boolean(configuration.modelConfig.supports_images))
      this.rememberModel(model)
      return { model: s.stored.model, thinking: selected, contextWindow: r.contextWindow ?? null }
    })
  }

  /** 手动压缩上下文：会话空闲时让引擎把对话历史换成摘要。压缩记录经 event/stream 投影，这里只回写用量并汇报结果 */
  compact(id: string): Promise<SessionCompactResult> {
    const s = this.must(id)
    return this.configureSession(s, async () => {
      await this.deps.ensureEngine()
      if (!isActive(s)) await this.resources.activate(s, this.sessionConfig(s.stored.model, s.stored.thinking ?? null))
      this.takeCompaction(s)
      const r = await this.deps.engine.compact(s.stored.id)
      const context = r.contextWindow ? { used: r.contextUsed ?? 0, window: r.contextWindow } : (s.stored.context ?? null)
      if (context) this.writeState(s, { context })
      const outcome = this.takeCompaction(s)
      return { context, skipped: outcome?.skipped ?? false, ...(outcome?.tokensSaved !== undefined ? { tokensSaved: outcome.tokensSaved } : {}) }
    })
  }

  /** 归档的会话收到新输入就回到列表：只改 meta，去掉键并向所有客户端广播 */
  private unarchive(s: LiveSession): void {
    if (!s.stored.archivedAt) return
    const eventSeq = this.deps.store.setState(s.stored.id, { archivedAt: undefined })
    this.deps.clients.broadcast(M.sessionState.name, { sessionId: s.stored.id, state: { archivedAt: null }, finish: false, eventSeq })
  }

  /** 取走引擎在本次压缩期间发来的结果；事件先于 RPC 响应到达 */
  private takeCompaction(s: LiveSession): LiveSession['compaction'] {
    const outcome = s.compaction
    s.compaction = null
    return outcome
  }

  setThinking(id: string, provided: boolean, thinking: ModelThinking | null, client: AgentContext): Promise<{ thinking: ModelThinking }> {
    const s = this.must(id)
    return this.configureSession(s, async () => {
      if (!provided) throw RequestError.invalidParams({ reason: 'thinking_required' })
      const configuration = this.sessionConfig(s.stored.model, thinking)
      let selected = configuration.modelConfig.thinking
      await this.deps.ensureEngine()
      if (!isActive(s)) {
        await this.resources.activate(s, configuration)
        s.modelConfigStale = this.stale(s, configuration, selected)
      } else {
        selected = await this.deps.engine.setThinking(s.stored.id, selected)
      }
      this.watch(s, client)
      this.writeState(s, { thinking: selected })
      return { thinking: selected }
    })
  }

  // ---------- 历史 ----------

  /** 分页历史：工具输出只带头部，全文按需读取 */
  page(id: string, options: { limit?: number; cursor?: string; direction?: HistoryDirection }): SessionHistoryPage {
    const page = this.deps.store.page(id, options)
    return { ...page, toolCalls: Object.fromEntries(Object.entries(page.toolCalls).map(([key, tool]) => [key, this.clientTool(tool)])) }
  }

  /** 后台命令：get 读引擎里的实时输出（引擎不在或任务已不在引擎里时只有记录），cancel 让引擎停止，状态经任务通知回来 */
  async task(request: SessionTaskRequest): Promise<SessionTaskResponse> {
    const s = this.must(request.sessionId)
    const task = s.stored.tasks?.find((item) => item.id === request.taskId)
    if (!task) throw RequestError.resourceNotFound(request.taskId)
    if (task.type !== 'process') throw RequestError.invalidParams({ reason: 'not_a_process' })
    if (request.action === 'cancel') {
      if (task.status !== 'running' || !isActive(s)) return { task: { ...task }, stopped: false }
      try {
        const r = await this.deps.engine.cancelTask(s.stored.id, task.id)
        return { task: { ...task }, stopped: r.stopped }
      } catch (error) {
        if (error instanceof EngineRpcError) throw new RequestError(error.code, error.message)
        throw error
      }
    }
    if (!isActive(s)) return { task: { ...task } }
    try {
      const info = await this.deps.engine.getTask(s.stored.id, task.id)
      // 后台命令的输出要看最新的那一段：dev server 这类长跑进程的缓冲会一直涨，截开头等于把面板冻在
      // 刚启动那几屏上，越跑越没用。取尾部，和工具调用的输出预览（那是已结束的一次性结果）相反。
      return { task: { ...task }, ...(info.result !== undefined ? { output: info.result.slice(-TOOL_OUTPUT_PREVIEW_CHARS) } : {}) }
    } catch {
      return { task: { ...task } }
    }
  }

  toolOutput(id: string, toolCallId: string): ToolOutputResponse {
    if (!this.deps.store.get(id)) throw RequestError.resourceNotFound(id)
    const tool = this.deps.store.toolCall(id, toolCallId)
    if (!tool) throw RequestError.resourceNotFound(toolCallId)
    const output = tool.output ?? ''
    return { output, length: output.length }
  }

  // ---------- 资源 ----------

  resourceState(id: string): Promise<SessionResourceState> {
    return this.resources.refreshState(this.must(id))
  }

  /**
   * 技能菜单只要调用名和描述，本地资源库里都有，按会话的启用偏好筛一遍即可。
   * 不能为此把引擎会话 resume 起来：那意味着凭证解析、MCP 子进程和上下文重建，浏览历史会话时不该发生。
   * 真正发消息时 waitForRequestedSkill 仍以引擎的 skill/list 为准。
   */
  async changeResources(id: string, change: ResourcePreferenceChange): Promise<SessionResourceState> {
    const s = this.must(id)
    const state = await this.resources.change(s, change)
    // 打开能力提供的服务：能力不可用要明说原因；可用但会话还没在引擎里，就恢复它，让访问立刻生效
    const capability = change.kind === 'resource' && change.enabled && change.id.startsWith('mcp/') ? this.capabilityOf(change.id.slice('mcp/'.length)) : undefined
    if (capability && this.deps.capabilities) {
      await this.deps.ensureEngine()
      const availability = this.deps.capabilities.summary()[capability]
      if (!availability?.available) {
        if (availability?.reason === 'mcp_name_conflict') return state
        throw new Error(availability?.reason ?? 'capability_unavailable')
      }
      if (!isActive(s)) await this.resources.activate(s, this.sessionConfig(s.stored.model, s.stored.thinking ?? null))
      return this.resources.state(s)
    }
    return state
  }

  designStyleDecision(id: string, decision: 'selected' | 'skipped', ref?: DesignResourceRef): { design: DesignTaskState } {
    const stored = this.deps.store.get(id)
    if (!stored) throw RequestError.resourceNotFound(id)
    if (stored.design?.designType !== 'prototype' && stored.design?.designType !== 'slide_deck') throw RequestError.invalidParams({ reason: 'not_a_prototype_session' })
    const styleRef = decision === 'selected' ? resourceRef(ref, 'style') : null
    if (decision === 'selected' && !styleRef) throw RequestError.invalidParams({ reason: 'style_ref_required' })
    const design: DesignTaskState = { ...stored.design, styleDecision: decision, styleRef }
    persistDesignStyleDecision(stored.cwd, design, decision, styleRef)
    const eventSeq = this.deps.store.setState(id, { design })
    this.deps.clients.broadcast(M.sessionState.name, { sessionId: id, state: { design }, finish: false, eventSeq })
    return { design }
  }

  designAction(id: string, action: DesignHostAction): Promise<DesignHostActionResponse> {
    const existing = this.designTasks.get(id)
    if (existing) {
      if (existing.action === action) return existing.promise
      throw RequestError.invalidParams({ reason: 'design_action_in_progress' })
    }
    const task = this.runDesignAction(id, action).finally(() => this.designTasks.delete(id))
    this.designTasks.set(id, { action, promise: task })
    return task
  }

  private async runDesignAction(id: string, action: DesignHostAction): Promise<DesignHostActionResponse> {
    const stored = this.deps.store.get(id)
    if (!stored) throw RequestError.resourceNotFound(id)
    const current = stored.design
    if (!current) throw RequestError.invalidParams({ reason: 'not_a_design_session' })
    if (current.phase === 'APPLICATION') throw RequestError.invalidParams({ reason: 'design_session_is_application' })
    if (action === 'generate_application' && current.phase !== 'READY_TO_GENERATE') throw RequestError.invalidParams({ reason: 'design_not_ready_to_generate' })
    const provider = this.deps.designProvider
    if (!provider) throw RequestError.invalidParams({ reason: 'design_provider_unavailable' })
    const active = action === 'generate_application' ? { ...current, phase: 'GENERATING_APPLICATION' as const } : current
    if (active !== current) {
      const eventSeq = this.deps.store.setState(id, { design: structuredClone(active) })
      this.deps.clients.broadcast(M.sessionState.name, { sessionId: id, state: { design: active }, finish: false, eventSeq })
    }
    let next
    try {
      next = await provider.run({ action, session: { ...structuredClone(stored), design: structuredClone(active) }, designPath: join(stored.cwd, current.localDesignPath) })
      validateProviderResult(active, next, action)
    } catch (error) {
      if (active !== current) {
        const eventSeq = this.deps.store.setState(id, { design: structuredClone(current) })
        this.deps.clients.broadcast(M.sessionState.name, { sessionId: id, state: { design: current }, finish: false, eventSeq })
      }
      throw error
    }
    const eventSeq = this.deps.store.setState(id, { design: structuredClone(next) })
    this.deps.clients.broadcast(M.sessionState.name, { sessionId: id, state: { design: next }, finish: false, eventSeq })
    return { design: next }
  }

  private async decorateDesignConfig(sessionId: string, cwd: string, design: DesignTaskState | undefined, resourceConfig: EngineResourceConfig): Promise<EngineResourceConfig> {
    if (!design) return resourceConfig
    resourceConfig.revision += 1
    const ruleId = `design-task/${sessionId}`
    if (!resourceConfig.rules.some(rule => rule.id === ruleId)) resourceConfig.rules.push({ id: ruleId, path: join(cwd, design.localDesignPath, 'DESIGN_TASK.md'), version: '1', enabled: true })
    resourceConfig.mcp_config.servers = resourceConfig.mcp_config.servers.filter(server => server.name !== 'monkeyai-canvas' && server.name !== 'monkeyai-media')
    if (design.canvasId) {
      resourceConfig.mcp_config.servers.push(await this.deps.canvasMcp.configuration(sessionId))
      resourceConfig.mcp_config.servers.push(await this.deps.mediaMcp.configuration(sessionId))
    }
    return resourceConfig
  }

  // ---------- 生命周期 ----------

  /**
   * 一次性会话（_meta.runOnce）：只装点名的能力，不带账号资源，不写记录也不进列表；跑完一轮即删除。
   * 没人能应答审批，默认免审批模式；必须给出已存在的工作目录与模型
   */
  private async newOneShot(cwd: string, meta: Record<string, unknown>, cx: AgentContext): Promise<NewSessionResponse> {
    if (!cwd.trim() || !isAbsolute(cwd) || !folderAvailable(cwd)) throw RequestError.invalidParams({ reason: 'invalid_cwd' })
    if (typeof meta.model !== 'string' || !meta.model) throw RequestError.invalidParams({ reason: 'missing_model' })
    const mode = (typeof meta.mode === 'string' ? meta.mode : 'bypassPermissions') as PermissionMode
    if (!MODES.some((item) => item.id === mode)) throw RequestError.invalidParams({ reason: 'unknown_permission_mode' })
    const capabilities = capabilityPayloads(meta.capabilities)
    const configuration = this.sessionConfig(meta.model, (Object.hasOwn(meta, 'thinking') ? meta.thinking : this.deps.local.modelThinking()[meta.model] ?? null) as ModelThinking | null)
    await this.deps.ensureEngine()
    await this.deps.capabilities?.ready()
    const prepared = capabilities ? await this.deps.engine.prepareSession?.() : undefined
    const scope: CapabilityScope = { ...(prepared ? { id: prepared.sessionId } : {}), cwd, ...(capabilities ? { capabilities } : {}), namedOnly: true }
    const empty: EngineResourceConfig = { revision: 1, rules: [], skills: [], experts: [], builtin_tools: {}, mcp_config: { servers: [] } }
    const resourceConfig = this.resources.decorate(empty, { enabled: {}, tool_states: {}, builtin_tools: {}, connector_bindings: {} }, scope)
    const sessionId = await this.oneShots.create({ ...(prepared ? { sessionId: prepared.sessionId } : {}), cwd, ...configuration, permissionMode: mode, resourceConfig, preloadTools: this.resources.preloadTools(resourceConfig, scope) }, this.deps.clients.link(cx))
    return { sessionId, modes: this.modeState(mode), _meta: { runOnce: true, cwd, model: meta.model } }
  }

  async newSession(cwd: string, meta: Record<string, unknown> | null, cx: AgentContext): Promise<NewSessionResponse> {
    const { engine, store, projects, local, models, profileDir } = this.deps
    if (this.deps.closing()) throw new Error('Runtime is shutting down')
    if (meta?.runOnce === true) return this.newOneShot(cwd, meta, cx)
    const projectId = typeof meta?.projectId === 'string' && meta.projectId ? meta.projectId : undefined
    const selectedDesign = designSelection(meta?.design)
    const capabilities = capabilityPayloads(meta?.capabilities)
    if (projectId) {
      const project = projects.get(projectId)
      if (!project) throw RequestError.resourceNotFound(projectId)
      if (project.cwd !== cwd) throw RequestError.invalidParams({ reason: 'project_folder_mismatch' })
      // 项目的文件夹是在应用之外改名或删掉的，和用户随手填错一个路径不是一回事：界面要能提示去重新指定文件夹
      if (!folderAvailable(cwd)) throw RequestError.invalidParams({ reason: 'project_folder_missing' })
    }
    // 非空的 cwd 必须是已存在的绝对目录，否则引擎会按自己的进程目录解析，之后的 realpath 只会给出难懂的 ENOENT；
    // 空字符串表示普通对话，由运行时创建默认工作区
    if (cwd.trim() && !(isAbsolute(cwd) && folderAvailable(cwd))) throw RequestError.invalidParams({ reason: 'invalid_cwd' })
    const mode = (typeof meta?.mode === 'string' ? meta.mode : 'auto') as PermissionMode
    if (!MODES.some((item) => item.id === mode)) throw RequestError.invalidParams({ reason: 'unknown_permission_mode' })
    const requestedExpertId = typeof meta?.profile === 'string' && meta.profile ? meta.profile : undefined
    const expertId = selectedDesign ? BUILTIN_DESIGN_EXPERT_ID : requestedExpertId
    const preparationDeadline = Date.now() + NEW_SESSION_PREPARATION_MS
    if (expertId && this.deps.resources?.serverExperts().some(e => e.id === expertId)) await this.resources.prepareExpert(expertId, preparationDeadline)
    // 模型优先级：显式指定 > 专家的默认模型 > 最近成功使用的模型（不可用时由目录兜底）。
    const modelId = (typeof meta?.model === 'string' && meta.model) || (expertId ? this.expertModel(expertId) : undefined) || models.defaultId() || undefined
    const selectedThinking = meta && Object.hasOwn(meta, 'thinking') ? meta.thinking : modelId ? local.modelThinking()[modelId] : null
    const configuration = this.sessionConfig(modelId, (selectedThinking ?? null) as ModelThinking | null)
    const thinking = configuration.modelConfig.thinking
    const startedAt = Date.now()
    const mark = (phase: string, since = startedAt) => this.deps.log(`[session/new] ${phase} ${Date.now() - since}ms total=${Date.now() - startedAt}ms`)
    const engineStartedAt = Date.now()
    await this.deps.ensureEngine()
    mark('ensureEngine', engineStartedAt)
    const prepareStartedAt = Date.now()
    const prepared = await this.resources.prepareNew(expertId, meta?.resourceChanges, preparationDeadline)
    mark('prepareNew', prepareStartedAt)
    const { resolved, preferences: resourcePreferences } = prepared
    let resourceConfig = prepared.config
    let activatedId: string | undefined
    let preparedId: string | undefined
    try {
      const isDefaultWorkspace = !cwd.trim()
      if (isDefaultWorkspace) {
        const workspaces = join(profileDir, 'workspaces')
        mkdirSync(workspaces, { recursive: true, mode: 0o700 })
        // 目录名用和项目 ID 一样的 UUID：不删的工作区会越积越多，6 位随机尾巴太短，也不该靠 mkdtemp 的重试撞运气
        cwd = join(workspaces, `chat-${randomUUID()}`)
        mkdirSync(cwd, { mode: 0o700 })
      }
      const template = await prepareDesignTemplate(cwd, selectedDesign)
      // 点名的能力按会话识别请求（X-MonkeyAI-Session-ID），要在建会话前拿到 ID
      const preparedSession = selectedDesign || capabilities ? await engine.prepareSession?.() : undefined
      preparedId = preparedSession?.sessionId
      const scope: CapabilityScope = { ...(preparedId ? { id: preparedId } : {}), cwd, ...(capabilities ? { capabilities } : {}) }
      resourceConfig = this.resources.decorate(resourceConfig, resourcePreferences, scope)
      let design = selectedDesign && preparedId ? initializeDesignTask(cwd, preparedId, selectedDesign, Boolean(this.deps.designProvider), undefined, template) : undefined
      if (design) {
        await this.decorateDesignConfig(preparedId!, cwd, design, resourceConfig)
        for (const server of resourceConfig.mcp_config.servers) {
          const names = server.tool_filter?.whitelist ?? []
          if (names.includes('get_design_brief_schema') && names.includes('create_design_session')) server.tool_filter = { whitelist: [...DESIGN_AGENT_TOOL_ALLOWLIST] }
        }
      }
      const createStartedAt = Date.now()
      const r = await engine.createSession({ sessionId: preparedId, cwd, ...configuration, permissionMode: mode, expertId, resourceConfig, preloadTools: design ? (design.designType === 'slide_deck' ? withSlideResearchPreload(DESIGN_PRELOAD_TOOLS, resourceConfig) : DESIGN_PRELOAD_TOOLS) : this.resources.preloadTools(resourceConfig, scope) }).catch((error) => {
        // 只移除本次创建的空目录；如果引擎已写入文件，就保留它们。
        if (isDefaultWorkspace) {
          try {
            rmdirSync(cwd)
          } catch {}
        }
        throw error
      })
      activatedId = r.sessionId
      mark('engine.createSession', createStartedAt)
      if (this.deps.closing()) throw new Error('Runtime is shutting down')
      if (!isDefaultWorkspace) local.setLastWorkspace(cwd)
      const now = new Date().toISOString()
      if (!design && selectedDesign) {
        design = initializeDesignTask(cwd, r.sessionId, selectedDesign, Boolean(this.deps.designProvider), undefined, template)
        await this.decorateDesignConfig(r.sessionId, cwd, design, resourceConfig)
        for (const server of resourceConfig.mcp_config.servers) {
          const names = server.tool_filter?.whitelist ?? []
          if (names.includes('get_design_brief_schema') && names.includes('create_design_session')) server.tool_filter = { whitelist: [...DESIGN_AGENT_TOOL_ALLOWLIST] }
        }
        await engine.updateResources(r.sessionId, resourceConfig)
      }
      const stored = store.create({
        id: r.sessionId,
        projectId,
        cwd,
        isDefaultWorkspace: isDefaultWorkspace || undefined,
        model: modelId,
        expertId: r.expertId,
        resourceRevision: resourceConfig.revision,
        resourceIds: this.resources.ids(resourceConfig),
        resourcePreferences,
        resourcePreferencesRevision: 1,
        skillSelectionVersion: 2,
        thinking,
        mode,
        status: 'created',
        createdAt: now,
        updatedAt: now,
        context: r.contextWindow ? { used: 0, window: r.contextWindow } : undefined,
        design,
        ...(capabilities ? { capabilities } : {}),
      })
      const live = newLiveSession(stored, 'ready')
      live.capabilitySupportsImages = Boolean(configuration.modelConfig.supports_images)
      live.modelConfigStale = this.stale(live, configuration, thinking)
      this.sessions.set(stored.id, live)
      this.deps.clients.watch(stored.id, cx)
      this.resources.adopt(live, prepared.expert, resolved, resourceConfig, r.resources, prepared.resolution)
      await this.resources.queue(live)
      this.rememberModel(modelId)
      mark('return', startedAt)
      return {
        sessionId: stored.id,
        modes: this.modeState(mode),
        _meta: { cwd, isDefaultWorkspace, model: modelId, thinking, expertId: r.expertId, contextWindow: r.contextWindow ?? null, ...(projectId ? { projectId } : {}), ...(design ? { design } : {}), ...(capabilities ? { capabilities } : {}) },
      }
    } catch (error) {
      if (activatedId && !this.sessions.has(activatedId)) {
        await engine.destroySession(activatedId).catch(() => {})
        this.resources.release(activatedId)
      } else if (preparedId) {
        await engine.deleteSession(preparedId).catch(() => false)
      }
      throw error
    } finally {
      this.resources.release(prepared.preparationId)
    }
  }

  async loadSession(id: string, cx: AgentContext): Promise<LoadSessionResponse> {
    // 需要重建投影的大会话先分块重建，不让同步加载卡住其它会话
    await this.deps.store.prepare(id)
    const s = this.must(id)
    this.watch(s, cx)
    try { await this.ensureActive(s) }
    catch (error) { if (!s.connectorError && !s.workspaceError) throw error; this.resources.notify(s) }
    // Unavailable credentials do not prevent reading history or choosing another credential.
    // 工作目录没了同理：历史都在本机记录里，读它不碰文件系统，没理由连看都不让看。
    // 有界回放；完整历史通过扩展方法的 cursor 分页读取。这条路径不记新事件。
    const page = this.deps.store.page(id, { limit: 100 })
    if (this.deps.clients.messageSnapshots(cx)) {
      // 同步排入整页快照后再让出，避免新回复的增量越过尚未发出的消息基线。
      await Promise.all(page.messages.map(m => {
        const toolCalls = Object.fromEntries(m.parts.flatMap(part => part.type === 'tool_call' && page.toolCalls[part.toolCallId] ? [[part.toolCallId, this.clientTool(page.toolCalls[part.toolCallId])]] : []))
        return cx.notify(M.sessionMessage.name, { sessionId: id, message: m, toolCalls, eventSeq: page.eventSeq })
      }))
    } else for (const m of page.messages) {
      const messageCanvasNodes = m.parts.flatMap(part => part.type === 'canvas_node' ? [part] : [])
      const replay = (update: SessionUpdate, extra?: Record<string, unknown>) =>
        cx.notify(methods.client.session.update, { sessionId: id, update, _meta: { messageId: m.id, messageAt: m.at, eventSeq: page.eventSeq, replay: true, messageCanvasNodes, ...extra } })
      for (const part of m.parts) {
        if (part.type === 'canvas_node') continue
        if (part.type === 'tool_call') {
          const tool = page.toolCalls[part.toolCallId]
          if (tool) await replay(toolCallUpdate(tool, true), toolOutputMeta(tool))
        } else if (part.type === 'file') {
          await replay({ sessionUpdate: 'user_message_chunk', content: { type: 'resource_link', uri: part.uri, name: part.name } })
        } else if (part.type === 'compaction') {
          await replay(compactionUpdate(part, m.id))
        } else if (part.type === 'error') {
          await replay(errorUpdate(part))
        } else {
          const sessionUpdate = part.type === 'thought' ? 'agent_thought_chunk' : m.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk'
          await replay({ sessionUpdate, content: { type: 'text', text: part.text } })
        }
      }
    }
    return { modes: this.modeState(s.stored.mode), _meta: { eventSeq: page.eventSeq, history: { hasMore: page.olderCursor !== null, nextCursor: page.olderCursor } } }
  }

  async closeSession(id: string): Promise<void> {
    if (this.oneShots.has(id)) return this.oneShots.release(id)
    this.deps.canvasMcp.release(id)
    this.deps.mediaMcp.release(id)
    const s = this.sessions.get(id)
    if (!s) return
    const { engine, store, clients } = this.deps
    const active = isActive(s)
    this.pauseQueue(s)
    s.submission?.abort.abort()
    setPhase(s, 'closing')
    this.resources.onClosing(s)
    if (this.deps.capabilities) await this.deps.capabilities.revoke(id, false, scopeOf(s)).catch(error => this.deps.log('capability revoke failed: ' + String(error)))
    // 等待中的审批以拒绝收尾，引擎那边不会永久挂起。子会话在引擎里不是独立实例，不向引擎取消或销毁
    await this.approvals.drain(id)
    if (this.busy(s) && !s.stored.parent) await engine.cancel(id).catch(() => {})
    if (active) await engine.destroySession(id).catch(() => {})
    this.resources.onClosed(s)
    if (store.hasPending(id)) this.finishTurn(s, { sessionId: id, stopReason: 'interrupted' })
    store.release(id)
    this.sessions.delete(id)
    clients.forget(id)
  }

  /** 删除会话：先按 closeSession 收尾，再让引擎删掉它自己的持久化目录。引擎不支持、起不来或删除失败只记日志，本地照删；移除账号时会连引擎目录一起清掉兜底。子会话引擎里没有，只删本地 */
  async deleteSession(id: string): Promise<void> {
    const child = Boolean(this.sessions.get(id)?.stored.parent ?? this.deps.store.get(id)?.parent)
    await this.closeSession(id)
    if (this.deps.closing() || child) return
    try {
      await this.deps.ensureEngine()
      if (!(await this.deps.engine.deleteSession(id))) this.deps.log(`session ${id}: engine has no sessionDelete capability, its own session data is kept`)
    } catch (error) {
      this.deps.log(`session ${id}: engine-side delete failed: ${(error as Error).message}`)
    }
  }

  /** 关停：所有会话并发收尾，调用方负责总预算 */
  closeAll(): Promise<unknown> {
    return Promise.allSettled(this.ids().map((id) => this.closeSession(id)))
  }

  // ---------- 一轮对话 ----------

  private requestedSkill(s: LiveSession, text: string): { name: string; ids: string[]; version: string } | undefined {
    const match = /^\s*\/([^\s/\\]+)(?:\s|$)/u.exec(text)
    if (!match) return
    const name = match[1].toLowerCase()
    const fixed = s.resourceExpert?.skills.find(skill => skill.name.toLowerCase() === name)
    if (fixed) {
      if (fixed.invokable === false) throw new Error('此技能不能直接使用：' + fixed.name)
      return { name: fixed.name, ids: [], version: s.resourceExpert!.version }
    }
    const compiled = this.deps.library.skills
    const ids = new Set(compiled.map(s => s.id))
    const catalog = (this.deps.resources?.serverSkills() ?? []).filter(s => !ids.has('skill/server/' + s.id)).map(s => ({ id: 'skill/server/' + s.id, name: s.name, commandName: s.command_name, version: s.version ?? '', invokable: s.invokable, error: undefined }))
    const candidates = [...compiled, ...catalog].filter(skill => (skill.commandName ?? skill.name).toLowerCase() === name)
    if (!candidates.length) return
    const preferences = this.resources.preferences(s)
    const selected = candidates.filter(skill => preferences.enabled[skill.id] === true && !skill.error && skill.invokable !== false)
    if (!selected.length) throw new Error('技能未启用或暂不可用：' + match[1])
    if (selected.length > 1) throw new Error('有多个同名技能，请只启用其中一个：' + match[1])
    return { name: selected[0].commandName ?? selected[0].name, ids: selected.map(skill => skill.id), version: selected[0].version }
  }

  /** Resource preparation is asynchronous; an explicit slash must not fall through as ordinary text. */
  private async waitForRequestedSkill(s: LiveSession, text: string, signal: AbortSignal, version?: string): Promise<void> {
    const { engine } = this.deps
    const deadline = Date.now() + 20_000
    while (true) {
      signal.throwIfAborted()
      const skill = this.requestedSkill(s, text)
      if (!skill) throw new Error('技能已变化，请重新选择')
      version ??= skill.version
      if (version !== skill.version) throw new Error('技能已变化，请重新选择')
      const available = await engine.listSkills(s.stored.id)
      signal.throwIfAborted()
      const current = this.requestedSkill(s, text)
      if (!current || current.name !== skill.name || current.version !== skill.version || JSON.stringify(current.ids) !== JSON.stringify(skill.ids)) throw new Error('技能已变化，请重新选择')
      const snapshot = await engine.listResources(s.stored.id)
      signal.throwIfAborted()
      const records = snapshot.items.filter(item => item.kind === 'skill' && (skill.ids.includes(item.id) || item.source === 'active_expert' && item.name === skill.name))
      const ready = skill.ids.length
        ? skill.ids.every(id => records.some(item => item.id === id && item.enabled && item.available && item.version === this.deps.library.skills.find(candidate => candidate.id === id)?.version))
        : records.some(item => item.source === 'active_expert' && item.enabled && item.available && item.name === skill.name)
      if (ready && snapshot.revision >= (s.stored.resourceRevision ?? 0) && available.some(item => item.name.toLowerCase() === skill.name.toLowerCase())) return
      if (records.length && records.every(item => item.status === 'failed' || item.status === 'disabled' || item.reason === 'workflow_internal')) throw new Error('技能暂不可用：' + skill.name)
      if (Date.now() >= deadline) throw new Error('技能仍在准备，请稍后重试：' + skill.name)
      await delay(30, undefined, { signal })
    }
  }

  private queueSnapshot(s: LiveSession): SessionQueueSnapshot {
    return { ...this.deps.store.queue(s.stored.id), ...(s.submission?.id ? { submittingId: s.submission.id, ...(s.submission.preparing ? { preparing: true } : {}), ...(s.submission.messageId ? { submittingMessageId: s.submission.messageId } : {}) } : {}), editingIds: [...(s.queueEdits ?? [])].filter(([, edit]) => edit.owner).map(([id]) => id) }
  }

  private notifyQueue(s: LiveSession): SessionQueueResponse {
    const response = { sessionId: s.stored.id, queue: this.queueSnapshot(s), eventSeq: this.deps.store.sequence(s.stored.id) }
    for (const cx of this.deps.clients.targets(s.stored.id)) void cx.notify(M.sessionState.name, { ...response, state: {}, finish: false }).catch(() => {})
    return response
  }

  private saveQueue(s: LiveSession, queue: SessionQueue): void {
    this.deps.store.setQueue(s.stored.id, queue)
    this.notifyQueue(s)
  }

  private setQueueEdit(s: LiveSession, id: string, edit?: QueueEdit): SessionQueueResponse {
    const edits = s.queueEdits ??= new Map()
    const previous = edits.get(id)
    if (edit) edits.set(id, edit)
    else edits.delete(id)
    try { this.deps.store.setState(s.stored.id, {}) }
    catch (error) {
      if (previous) edits.set(id, previous)
      else edits.delete(id)
      throw error
    }
    return this.notifyQueue(s)
  }

  private ownsQueueEdit(edit: QueueEdit | undefined, editId: string | undefined, cx: AgentContext): boolean {
    return Boolean(edit?.owner && edit.editId === editId && this.deps.clients.keyOf(edit.owner) === this.deps.clients.keyOf(cx))
  }

  private pauseQueue(s: LiveSession, force = false): void {
    try {
      const queue = this.deps.store.queue(s.stored.id)
      if (!queue.paused && (force || queue.messages.length)) this.saveQueue(s, { ...queue, paused: true })
    } catch (error) {
      if (force) throw error
      this.deps.log('queue pause: ' + String(error))
    }
  }

  private busy(s: LiveSession): boolean {
    return Boolean(s.turn || s.stored.status === 'running' || this.deps.store.hasPending(s.stored.id))
  }

  private currentSubmission(s: LiveSession, submission: MessageSubmission): void {
    if (submission.automatic && this.deps.store.queue(s.stored.id).paused) submission.abort.abort()
    submission.abort.signal.throwIfAborted()
    if (this.deps.closing() || s.phase === 'closing' || this.sessions.get(s.stored.id) !== s || s.submission !== submission) throw new Error('Session closed')
  }

  private async preparing<T>(task: Promise<T>, submission: MessageSubmission): Promise<T> {
    const signal = submission.abort.signal
    let onAbort: () => void = () => {}
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
    })
    try { return await Promise.race([task, aborted]) }
    finally { signal.removeEventListener('abort', onAbort) }
  }

  async queue(request: SessionQueueRequest, cx: AgentContext): Promise<SessionQueueResponse> {
    await this.deps.store.prepare(request.sessionId)
    const s = this.must(request.sessionId)
    if (s.phase === 'closing' || this.deps.closing()) throw RequestError.invalidRequest('Session closed')
    this.watch(s, cx)
    const read = () => this.deps.store.queue(s.stored.id)
    if (request.action === 'get') return this.notifyQueue(s)
    if (request.action === 'resume' || request.action === 'sendNow' || request.action === 'add' && request.sendIfIdle) {
      await s.cancelling
      if (this.sessions.get(s.stored.id) !== s || (s.phase as string) === 'closing' || this.deps.closing()) throw RequestError.invalidRequest('Session closed')
    }
    if (request.action === 'resume') {
      const queue = read()
      if (queue.dispatchingId && queue.dispatchingId !== s.submission?.id || queue.messages.some(message => message.steer?.state === 'unconfirmed')) throw new RequestError(-32000, '有消息的发送结果待确认，请先核对记录后删除或重发')
      this.saveQueue(s, { ...queue, paused: false })
      this.kickQueue(s)
      return this.notifyQueue(s)
    }
    const { id } = request
    const held = s.queueEdits?.get(id)
    const owned = this.ownsQueueEdit(held, 'editId' in request ? request.editId : undefined, cx)
    if (request.action === 'endEdit') {
      if (!owned) return this.notifyQueue(s)
      if (held!.saving) throw new RequestError(-32000, '这条消息正在保存，请稍后再试')
      this.setQueueEdit(s, id)
      this.kickQueue(s)
      return this.notifyQueue(s)
    }
    const queue = read()
    const sendIfIdle = request.action === 'add' && request.sendIfIdle && !this.busy(s) && !s.submission && !s.cancelling
    const message = queue.messages.find(item => item.id === id)
    if (request.action === 'add' && message) return this.notifyQueue(s)
    // 空队列的新输入不继承旧暂停；已有消息或仍在准备、取消中的提交继续遵守停止状态。
    if (request.action === 'add' && queue.paused && !queue.messages.length && !s.submission && !s.cancelling && !s.queueEdits?.size) this.saveQueue(s, { ...queue, paused: false })
    if (request.action !== 'add' && !message) throw new RequestError(-32000, '这条消息已发送或删除，请刷新列表')
    if (s.submission?.id === id || held?.saving) throw new RequestError(-32000, '这条消息正在提交，请稍后再试')
    if (message?.steer?.state === 'pending') throw new RequestError(-32000, '这条补充指令已提交，正在等待本轮接收')
    if ((queue.dispatchingId === id || message?.steer) && request.action !== 'remove' && request.action !== 'sendNow') throw new RequestError(-32000, '发送结果待确认，请先核对记录后删除或重发')
    if (request.action === 'beginEdit') {
      if (!this.deps.clients.alive(cx)) throw RequestError.invalidRequest('Client disconnected')
      if (owned) return this.notifyQueue(s)
      if (held) throw new RequestError(-32000, '这条消息正在其他窗口编辑')
      return this.setQueueEdit(s, id, { owner: this.deps.clients.link(cx), editId: request.editId, saving: false })
    }
    if (held && !(request.action === 'update' && owned)) throw new RequestError(-32000, '这条消息正在编辑，请先保存或取消编辑')
    if (request.action === 'update' && request.editId && !owned) throw new RequestError(-32000, '编辑状态已失效，请重新开始编辑')
    if (request.action === 'sendNow') {
      await this.dispatchQueued(s, id, true)
    } else if (request.action === 'remove') {
      this.saveQueue(s, { ...queue, messages: queue.messages.filter(item => item.id !== id), ...(queue.dispatchingId === id ? { dispatchingId: undefined } : {}) })
      // 未知结果的附件可能已进入引擎历史，保留它们。
      if (queue.dispatchingId !== id && !message!.steer) await discardQueuedAttachments(s.stored.cwd, message!.attachments).catch(error => this.deps.log(String(error)))
    } else if (request.action === 'move') {
      if (request.beforeId !== id) {
        const messages = queue.messages.filter(item => item.id !== id)
        const index = request.beforeId === null ? messages.length : messages.findIndex(item => item.id === request.beforeId)
        if (index < 0) throw new RequestError(-32000, '目标消息已发送或删除，请刷新列表')
        messages.splice(index, 0, message!)
        this.saveQueue(s, { ...queue, messages })
      }
    } else if (request.action === 'add' || request.action === 'update') {
      const edits = s.queueEdits ??= new Map()
      const edit = held ?? { saving: true }
      edit.saving = true
      edit.cancelled = false
      edits.set(id, edit)
      let staged: Awaited<ReturnType<typeof stageAttachments>> | undefined
      let saved = false
      try {
        const sources = this.attachmentSources(request.attachments ?? [])
        if (request.action === 'add' && s.stored.design) sources.push(...await this.deps.designCanvas.selectedAttachmentSources(s.stored.id))
        staged = await stageAttachments(s.stored.cwd, sources)
        if ((s.phase as string) === 'closing' || this.deps.closing() || this.sessions.get(s.stored.id) !== s) throw new Error('Session closed')
        const current = read()
        const previous = current.messages.find(item => item.id === id)
        if (request.action === 'update' && !previous) throw new Error('这条消息已发送或删除')
        const kept = (previous?.attachments ?? []).filter(file => request.action === 'add' || request.keepAttachments === undefined || request.keepAttachments.includes(file.path))
        if (request.action === 'update' && request.keepAttachments?.some(path => !previous!.attachments.some(file => file.path === path))) throw RequestError.invalidParams({ reason: 'invalid_attachment' })
        const canvasNodes = request.action === 'add' ? await this.canvasNodeReferences(s, request.canvasNodes) : previous?.canvasNodes
        const next = { id, text: request.text.trim(), attachments: [...kept, ...staged.references], ...(canvasNodes?.length ? { canvasNodes } : {}) }
        if (!next.text && !next.attachments.length) throw RequestError.invalidParams({ reason: 'empty_prompt' })
        const updated = { ...current, messages: previous ? current.messages.map(item => item.id === id ? next : item) : [...current.messages, next] }
        // 空闲直发会在下面立即广播 submitting 状态；不要先把同一条消息短暂显示成普通排队项。
        if (request.action === 'add' && request.sendIfIdle) this.deps.store.setQueue(s.stored.id, updated)
        else this.saveQueue(s, updated)
        saved = true
        await discardQueuedAttachments(s.stored.cwd, (previous?.attachments ?? []).filter(file => !kept.includes(file))).catch(error => this.deps.log(String(error)))
      } finally {
        if (!saved) await staged?.discard().catch(error => this.deps.log('queue attachment cleanup: ' + String(error)))
        if (edits.get(id) === edit) {
          edit.saving = false
          if (saved || !edit.owner) edits.delete(id)
          if (held && this.sessions.get(s.stored.id) === s && (s.phase as string) !== 'closing') {
            this.deps.store.setState(s.stored.id, {})
            this.notifyQueue(s)
          }
        }
        this.kickQueue(s, saved && sendIfIdle && !edit.cancelled ? id : undefined)
      }
    }
    this.kickQueue(s)
    return this.notifyQueue(s)
  }

  private attachmentSources(files: QueueInputAttachment[]): { name: string; path: string }[] {
    return files.map(file => {
      if (!file.uri.startsWith('file:')) throw new RequestError(-32000, 'attachment_not_local: ' + file.name)
      try { return { name: file.name, path: fileURLToPath(file.uri) } }
      catch { throw new RequestError(-32000, 'attachment_not_local: ' + file.name) }
    })
  }

  private async canvasNodeReferences(s: LiveSession, nodes: CanvasNodeReference[] | undefined): Promise<CanvasNodeReference[]> {
    if (!nodes) return []
    if (!s.stored.design || !Array.isArray(nodes) || nodes.length > 32) throw RequestError.invalidParams({ reason: 'invalid_canvas_nodes' })
    const unique = new Set<string>()
    for (const node of nodes) {
      if (!node || typeof node.id !== 'string' || !node.id || node.id.length > 256 || typeof node.title !== 'string' || !node.title.trim() || node.title.length > 256 || (node.nodeType !== 'image' && node.nodeType !== 'html') || unique.has(node.id)) throw RequestError.invalidParams({ reason: 'invalid_canvas_nodes' })
      unique.add(node.id)
    }
    const selected = await this.deps.designCanvas.getSelection(s.stored.id)
    const actual = new Map(selected.nodes.map(node => [node.id, node]))
    return nodes.map(reference => {
      const node = actual.get(reference.id)
      if (!node || node.type !== reference.nodeType) throw RequestError.invalidParams({ reason: 'invalid_canvas_nodes' })
      return { id: node.id, title: node.title?.trim() || (node.type === 'image' ? '图片图层' : '文字图层'), nodeType: node.type }
    })
  }

  private kickQueue(s: LiveSession, sendIfPaused?: string): void {
    if (this.deps.closing() || s.phase === 'closing' || this.sessions.get(s.stored.id) !== s || s.submission || s.cancelling || this.busy(s)) return
    try {
      const queue = this.deps.store.queue(s.stored.id)
      if (s.lateSteer && !queue.messages.some(message => message.id === s.lateSteer)) delete s.lateSteer
      // 用户在停止后明确发送新输入时，只发这条；旧队列继续暂停。忙碌检查在上方，不能转成 steer。
      // 收尾时没插进本轮的那条同理：用户明确要发它，不因队列暂停而搁置，也不连带放行其余消息。
      const wanted = sendIfPaused ?? s.lateSteer
      const immediate = Boolean(queue.paused && wanted)
      const first = immediate ? queue.messages.find(message => message.id === wanted) : queue.messages[0]
      if (queue.paused && !immediate || queue.dispatchingId || !first || first.steer || s.queueEdits?.has(first.id)) return
      if (first.id === s.lateSteer) delete s.lateSteer
      void this.dispatchQueued(s, first.id, immediate).catch(error => this.deps.log('queue send: ' + String(error)))
    } catch (error) { this.deps.log('queue read: ' + String(error)) }
  }

  private async dispatchQueued(s: LiveSession, id: string, immediate: boolean): Promise<void> {
    if (s.submission) throw new RequestError(-32000, '正在提交另一条消息，请稍后再试')
    const queue = this.deps.store.queue(s.stored.id)
    const message = queue.messages.find(item => item.id === id)
    if (!message || s.queueEdits?.has(id)) throw new RequestError(-32000, '消息已变化，请刷新列表')
    if (queue.dispatchingId && queue.dispatchingId !== id) throw new RequestError(-32000, '有消息的发送结果待确认')
    const submission: MessageSubmission = { id, abort: new AbortController(), submitted: false, automatic: !immediate, preparing: !isActive(s) || this.resources.needsPreparation(s) }
    const steering = immediate && this.busy(s)
    s.submission = submission
    let continueQueue = false
    try {
      // 先公布准备中的条目；落盘失败也必须释放本次提交占位。
      this.saveQueue(s, queue)
      if (steering) {
        await this.prepareInput(s, message.text, message.attachments, submission)
        this.currentSubmission(s, submission)
        if (this.busy(s)) {
          submission.steer = true
          this.unarchive(s)
          this.markDispatching(s, submission)
          await this.deps.engine.steer(s.stored.id, attachmentMessage(message.text, message.attachments, message.canvasNodes))
        } else {
          const turn = await this.startPrompt(s, message.text, [], submission, message.attachments, message.canvasNodes)
          void turn.completion.catch(() => {})
        }
      } else {
        if (!immediate && queue.paused) return
        const turn = await this.startPrompt(s, message.text, [], submission, message.attachments, message.canvasNodes)
        void turn.completion.catch(() => {})
      }
      const current = this.deps.store.queue(s.stored.id)
      this.saveQueue(s, { ...current, messages: submission.steer ? current.messages : current.messages.filter(item => item.id !== id), dispatchingId: undefined })
      continueQueue = true
    } catch (error) {
      if (this.sessions.get(s.stored.id) === s && s.submission === submission) {
        const current = this.deps.store.queue(s.stored.id)
        const busy = error instanceof EngineRpcError && /busy/i.test(error.message)
        // 本轮已决定收尾（引擎回"no longer accepting steer"）或已经收尾（回"not running"）：
        // 这条没进本轮，排到队首，本轮结束后第一个发，不当成错误。
        const late = submission.steer === true && error instanceof EngineRpcError && /no longer accepting steer|not running/i.test(error.message)
        const known = !submission.submitted || error instanceof EngineRpcError
        const pause = !known || !busy && !late && !immediate && !submission.abort.signal.aborted
        const messages = current.messages.map(item => item.id === id ? { ...item, steer: known ? message.steer : item.steer ? { ...item.steer, state: 'unconfirmed' as const } : undefined } : item)
        this.saveQueue(s, { ...current, paused: pause ? true : current.paused, messages: late ? [...messages.filter(item => item.id === id), ...messages.filter(item => item.id !== id)] : messages, ...(known ? { dispatchingId: undefined } : {}) })
        // finishTurn 的续发可能因这次提交占位而跳过，收尾后要补一次。
        continueQueue = busy || late || submission.abort.signal.aborted
        if (late) {
          if (current.paused) s.lateSteer = id
          return
        }
        if (!busy && !submission.abort.signal.aborted) this.writeState(s, { ...(!steering && !this.busy(s) ? { status: 'error' as const } : {}), lastError: errorReason(error) })
      }
      throw error
    } finally {
      if (s.submission === submission) {
        delete s.submission
        if (this.sessions.get(s.stored.id) === s) {
          if (!this.busy(s)) this.unconfirmSteers(s)
          try { this.deps.store.setState(s.stored.id, {}) }
          catch (error) { this.deps.log('queue submission state: ' + String(error)) }
          this.notifyQueue(s)
          if (continueQueue) this.kickQueue(s)
        }
      }
    }
  }

  private markDispatching(s: LiveSession, submission: MessageSubmission): void {
    this.currentSubmission(s, submission)
    submission.preparing = false
    if (submission.id) {
      const queue = this.deps.store.queue(s.stored.id)
      this.saveQueue(s, { ...queue, dispatchingId: submission.id, messages: queue.messages.map(message => message.id === submission.id ? { ...message, steer: submission.steer ? { state: 'pending', order: this.deps.store.sequence(s.stored.id) } : undefined } : message) })
    }
    submission.submitted = true
  }

  private unconfirmSteers(s: LiveSession): void {
    const queue = this.deps.store.queue(s.stored.id)
    if (!queue.messages.some(message => message.steer?.state === 'pending' && message.id !== s.submission?.id)) return
    this.saveQueue(s, { ...queue, paused: true, messages: queue.messages.map(message => message.steer?.state === 'pending' && message.id !== s.submission?.id ? { ...message, steer: { ...message.steer, state: 'unconfirmed' } } : message) })
  }

  private async prepareInput(s: LiveSession, text: string, files: QueuedAttachment[], submission: MessageSubmission): Promise<void> {
    const requested = this.requestedSkill(s, text)
    await this.preparing(this.resources.prepareSkills(s, submission.abort.signal), submission)
    if (requested) {
      const prepared = this.requestedSkill(s, text)
      if (!prepared || prepared.name !== requested.name || prepared.version !== requested.version || JSON.stringify(prepared.ids) !== JSON.stringify(requested.ids)) throw new Error('技能已变化，请重新选择')
    }
    await this.preparing(this.ensureActive(s), submission)
    this.currentSubmission(s, submission)
    if (this.deps.resources && !this.deps.resources.rulesReady()) throw new Error('规则尚未加载，请刷新配置后重试')
    const problem = s.connectorError ?? this.resources.ruleProblem(s)
    if (problem) throw new Error(problem)
    for (const file of files) {
      try { if (!statSync(join(s.stored.cwd, file.path)).isFile()) throw new Error() }
      catch { throw new Error('attachment_unavailable: ' + file.name) }
    }
    if (this.requestedSkill(s, text)) await this.preparing(this.waitForRequestedSkill(s, text, submission.abort.signal, requested?.version), submission)
    if (s.resourceTask) await this.preparing(s.resourceTask, submission)
    this.currentSubmission(s, submission)
    if (requested && JSON.stringify(this.requestedSkill(s, text)) !== JSON.stringify(requested)) throw new Error('技能已变化，请重新选择')
    const error = s.resourceError ?? s.connectorError ?? this.resources.ruleProblem(s)
    if (error) throw new Error(error)
  }

  private async startPrompt(s: LiveSession, text: string, files: QueueInputAttachment[], submission: MessageSubmission, savedFiles?: QueuedAttachment[], canvasNodes: CanvasNodeReference[] = []): Promise<{ completion: Promise<PromptResponse> }> {
    let staged: Awaited<ReturnType<typeof stageAttachments>> | undefined
    let turn: ActiveTurn | undefined
    try {
      if (this.busy(s)) throw new EngineRpcError(-32000, 'Session is busy')
      if (!savedFiles) staged = await this.preparing(stageAttachments(s.stored.cwd, this.attachmentSources(files), submission.abort.signal), submission)
      const attachments = savedFiles ?? staged!.references
      await this.prepareInput(s, text, attachments, submission)
      await this.deps.capabilities?.resume(s.stored.id)
      this.currentSubmission(s, submission)
      if (this.busy(s)) throw new EngineRpcError(-32000, 'Session is busy')
      const completion = new Promise<PromptResponse>((resolve, reject) => { turn = { resolve, reject } })
      void completion.catch(() => {})
      s.turn = turn!
      s.streamed = ''
      // 上一轮记下的错误不能带进这一轮：turn/stopped 只要归一出同一个码就会被误判成「已在转录里」，
      // 于是横幅被抑制，而这一轮的转录里根本没有 ErrorPart，错误就此消失
      s.errorReason = undefined
      if (s.phase === 'ready') setPhase(s, 'running')
      this.setStatus(s, 'running')
      this.unarchive(s)
      this.markDispatching(s, submission)
      await this.deps.engine.sendMessage(s.stored.id, attachmentMessage(text, attachments, canvasNodes))
      this.notifyUser(s, submission.id)
      return { completion }
    } catch (error) {
      if (turn && s.turn === turn) {
        if (error instanceof EngineRpcError && /busy/i.test(error.message)) {
          s.turn = null
          turn.reject(error)
          this.setStatus(s, 'running')
        } else this.finishTurn(s, { sessionId: s.stored.id, stopReason: submission.abort.signal.aborted ? 'interrupted' : 'error', error: (error as Error).message })
      }
      throw error
    } finally {
      if (!submission.submitted) await staged?.discard()
    }
  }

  async prompt(id: string, blocks: ContentBlock[], cx: AgentContext): Promise<PromptResponse> {
    if (this.oneShots.has(id)) return this.oneShots.prompt(id, blocks.map(block => block.type === 'text' ? block.text : '').filter(Boolean).join('\n'), this.deps.clients.link(cx))
    const s = this.must(id)
    const queue = this.deps.store.queue(id)
    if (s.submission || this.busy(s) || !queue.paused && queue.messages.length) throw RequestError.invalidRequest('session is busy')
    this.watch(s, cx)
    const text = blocks.map(b => b.type === 'text' ? b.text : b.type === 'resource_link' && !b.uri.startsWith('file:') ? `@${b.uri}` : '').filter(Boolean).join('\n')
    const files = blocks.filter((b): b is Extract<ContentBlock, { type: 'resource_link' }> => b.type === 'resource_link' && b.uri.startsWith('file:'))
    if (!text.trim() && !files.length) throw RequestError.invalidParams({ reason: 'empty_prompt' })
    const submission: MessageSubmission = { abort: new AbortController(), submitted: false }
    s.submission = submission
    let result: { completion: Promise<PromptResponse> }
    try { result = await this.startPrompt(s, text, files, submission) }
    catch (error) {
      if (submission.abort.signal.aborted) return { stopReason: 'cancelled' }
      if ((error as Error).message.startsWith('attachment_')) throw new RequestError(-32000, (error as Error).message)
      throw error
    } finally {
      if (s.submission === submission) delete s.submission
    }
    return result.completion
  }

  /** 停止子代理：后台的经引擎 subagent/cancel，前台的和父会话的轮次一起停 */
  private async cancelChild(child: LiveSession): Promise<void> {
    const parent = this.sessions.get(child.stored.parent!.sessionId)
    const task = parent?.stored.tasks?.find((item) => item.type === 'agent' && item.sessionId === child.stored.id)
    if (!parent || !task || task.status !== 'running') return
    if (!task.background) return this.cancel(parent.stored.id)
    if (!task.agentId || !isActive(parent)) return
    try {
      await this.deps.engine.cancelSubagent(parent.stored.id, task.agentId)
    } catch (error) {
      if (error instanceof EngineRpcError) throw new RequestError(error.code, error.message)
      throw error
    }
  }

  async cancel(id: string): Promise<void> {
    if (this.oneShots.has(id)) { await this.oneShots.cancel(id); return }
    const s = this.must(id)
    if (s.stored.parent) return this.cancelChild(s)
    this.pauseQueue(s, true)
    for (const edit of s.queueEdits?.values() ?? []) if (edit.saving) edit.cancelled = true
    s.submission?.abort.abort()
    await this.deps.capabilities?.stop(id).catch(error => this.deps.log('capability stop failed: ' + String(error)))
    if (s.submission && !s.submission.submitted && !s.turn && !this.busy(s)) {
      this.writeState(s, { status: 'interrupted' }, true)
      return
    }
    if (s.cancelling) return s.cancelling
    if (this.busy(s)) {
      const task = this.deps.engine.cancel(s.stored.id).then(() => {}).finally(() => { if (s.cancelling === task) delete s.cancelling })
      s.cancelling = task
      await task
    }
  }

  private finishTurn(s: LiveSession, info: EngineTurnStopped): void {
    if (this.restartPending) queueMicrotask(() => void this.applyConfigChange())
    const turn = s.turn
    s.turn = null
    if (s.phase === 'running') setPhase(s, 'ready')
    this.unconfirmSteers(s)
    if (info.stopReason !== 'complete') this.pauseQueue(s)
    const status = info.stopReason === 'complete' ? 'idle' : info.stopReason === 'interrupted' ? 'interrupted' : info.stopReason === 'error' ? 'error' : 'idle'
    this.writeState(
      s,
      {
        status,
        // 引擎发完 error 事件后还会用同一个字符串收尾：认出是同一条就沿用「已在转录里」，
        // 否则（panic、没发过 error 事件）转录里没痕迹，留给横幅。非报错收尾则把上一轮的错误清掉
        ...(status === 'error'
          ? { lastError: engineErrorReason(info.error) || 'turn failed', lastErrorInTranscript: (engineErrorReason(info.error) || 'turn failed') === s.errorReason }
          : { lastError: undefined, lastErrorInTranscript: undefined }),
        ...(info.contextUsed !== undefined && info.contextWindow ? { context: { used: info.contextUsed, window: info.contextWindow } } : {}),
      },
      true,
    )
    s.streamed = ''
    this.deps.store.flush(s.stored.id)
    // 这一轮改过的文件下一次 @ 搜索就要能看到
    forgetWorkspaceIndex(s.stored.cwd)
    // 前台子代理随轮次一起结束；投影已把它们的任务标为已停止，这里给还挂着的子会话收尾
    for (const child of this.children(s.stored.id)) {
      const task = s.stored.tasks?.find((item) => item.sessionId === child.stored.id)
      if (task && !task.background) this.finishChild(child, 'interrupted')
    }
    if (info.stopReason === 'complete') queueMicrotask(() => this.kickQueue(s))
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
}
