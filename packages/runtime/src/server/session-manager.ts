import { fileURLToPath } from 'node:url'
import { mkdirSync, mkdtempSync, rmdirSync, statSync } from 'node:fs'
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
import type { HistoryDirection, ModelThinking, ResourcePreferenceChange, SessionHistoryPage, SessionResourceState, ToolOutputResponse } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import type { Engine, EngineExchange, EngineEvent, EnginePermissionRequest, EngineQuestionRequest, EngineTurnStopped, PermissionMode, EngineModelConfig } from '../engines/types.ts'
import { EngineRpcError } from '../engines/ohmyagent/rpc.ts'
import * as config from '../engines/ohmyagent/config.ts'
import { toolTitle, toolKind } from '../engines/ohmyagent/tool-display.ts'
import type { ConfigSync } from '../sync/config-sync.ts'
import type { ResourceSync } from '../sync/resources.ts'
import type { ResourceLibrary } from '../sync/resource-library.ts'
import type { ModelRegistry } from '../models.ts'
import type { LocalConfig } from '../store/local-config.ts'
import type { ProjectStore } from '../store/projects.ts'
import type { SessionStore, StoredSession } from '../store/sessions.ts'

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}
import { attachmentMessage, stageAttachments } from '../store/attachments.ts'
import { ApprovalQueue, type PendingInteraction } from './approvals.ts'
import type { ClientRegistry } from './client-registry.ts'
import { previewToolCall, toolCallUpdate, toolOutputMeta, translateEngineEvent } from './engine-events.ts'
import { isActive, newLiveSession, setPhase, type ActiveTurn, type LiveSession } from './live-session.ts'
import { SessionResources } from './session-resources.ts'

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

/** 会话的模型配置：runtimeConfig 的非空结果，thinking 已归一化 */
type Configuration = { model: string; modelConfig: EngineModelConfig & { thinking: ModelThinking } }

export interface SessionManagerDeps {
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
}

export class SessionManager {
  readonly resources: SessionResources
  private readonly deps: SessionManagerDeps
  private readonly approvals: ApprovalQueue
  private readonly sessions = new Map<string, LiveSession>()
  /** 子代理会话 → 顶层会话，用于把子代理的原始消息归档到父会话 */
  private readonly sourceSessions = new Map<string, string>()
  private restartPending = false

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
    })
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
    return [...this.sessions.values()].filter((s) => s.turn).length
  }

  modeState(mode: string): SessionModeState {
    return { currentModeId: mode, availableModes: MODES }
  }

  /** 连接断开时由注册表回调：它手里的审批改投他处 */
  onClientClosed(): void {
    this.approvals.retarget()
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
      this.setStatus(s, 'running')
    })
    engine.on('turnStopped', (info) => {
      const s = this.sessions.get(info.sessionId)
      if (s) this.finishTurn(s, info)
    })
    engine.on('exit', () => {
      // 本地和解：运行中的会话标为中断，挂起的 prompt 结束
      for (const s of this.sessions.values()) {
        if (s.phase === 'closing') continue
        setPhase(s, 'created')
        this.approvals.clear(s.stored.id)
        this.resources.onEngineExit(s)
        if (s.turn || store.hasPending(s.stored.id) || s.stored.status === 'running') {
          this.finishTurn(s, { sessionId: s.stored.id, stopReason: 'interrupted' })
        }
      }
    })
  }

  /** 审批或提问不再需要用户回答（引擎撤回或运行时代答）：让客户端收掉卡片；审批附带工具调用 ID，客户端按它匹配卡片 */
  private notifyRequestClosed(sessionId: string, requestId: string, entry: PendingInteraction | undefined, reason: string): void {
    const toolCallId = entry?.kind === 'permission' ? (entry.params as { toolCall: { toolCallId: string } }).toolCall.toolCallId : undefined
    for (const cx of this.deps.clients.targets(sessionId)) void cx.notify(M.sessionRequestCancelled.name, { sessionId, requestId, ...(toolCallId ? { toolCallId } : {}), reason }).catch(() => {})
  }

  /** 引擎将被重启：内存里的实例全部作废，下次使用时重新激活 */
  resetForRestart(): void {
    for (const s of this.sessions.values()) if (s.phase !== 'closing') setPhase(s, 'created')
  }

  private onEngineMessage(exchange: EngineExchange): void {
    const parent = exchange.message.params?.parent_session_id
    const id = this.sessions.has(exchange.sessionId)
      ? exchange.sessionId
      : (this.sourceSessions.get(exchange.sessionId) ?? (typeof parent === 'string' ? (this.sessions.has(parent) ? parent : this.sourceSessions.get(parent)) : undefined))
    const s = id ? this.sessions.get(id) : undefined
    if (!s) return
    this.sourceSessions.set(exchange.sessionId, s.stored.id)
    s.lastEvent = this.deps.store.record(s.stored.id, { direction: exchange.direction, message: exchange.message, requestMethod: exchange.requestMethod })
  }

  private onEngineEvent(ev: EngineEvent): void {
    const s = this.sessions.get(ev.session_id)
    if (!s) return
    // 子代理的事件先只记日志，不混进主消息流（第一版）
    if (ev.parent_session_id) return
    const outcome = translateEngineEvent(ev, { id: s.stored.id, get streamed() { return s.streamed }, set streamed(value: string) { s.streamed = value }, title: s.stored.title, titleSource: s.stored.titleSource, updatedAt: s.stored.updatedAt }, (toolCallId) => this.deps.store.pendingTool(s.stored.id, toolCallId))
    if (outcome.unhandled) this.deps.log(`unhandled engine event: ${outcome.unhandled}`)
    if (outcome.lastError !== undefined) this.writeState(s, { lastError: outcome.lastError })
    for (const update of outcome.updates) this.notifyClient(s, update, outcome.toolOutput)
  }

  private notifyClient(s: LiveSession, update: SessionUpdate, extra?: Record<string, unknown>): void {
    const { store, clients, log } = this.deps
    const eventSeq = s.lastEvent?.eventSeq ?? store.sequence(s.stored.id)
    const message = store.activeMessage(s.stored.id)
    const messageId = s.lastEvent?.messageId ?? message?.id
    const fileUpdate = update.sessionUpdate === 'tool_call_update' && update.status === 'completed' && ['Write', 'Edit', 'NotebookEdit', 'apply_patch'].includes(update.name ?? '')
    // 发给所有打开本会话的在线连接；一个都没有时退到最近连上的客户端
    const targets = clients.targets(s.stored.id)
    if (!targets.length) {
      const fallback = clients.latest()
      if (fallback) targets.push(fallback)
    }
    for (const cx of targets)
      void cx
        .notify(methods.client.session.update, {
          sessionId: s.stored.id,
          update,
          _meta: { eventSeq, messageId, ...(message && message.id === messageId ? { messageAt: message.at } : {}), ...(fileUpdate ? { files: s.stored.files ?? [], ...(message ? { messageFiles: message.files ?? [] } : {}) } : {}), ...extra },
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

  writeState(s: LiveSession, state: Partial<StoredSession>, finish = false): void {
    const eventSeq = this.deps.store.setState(s.stored.id, state, finish)
    for (const cx of this.deps.clients.targets(s.stored.id)) void cx.notify(M.sessionState.name, { sessionId: s.stored.id, state, finish, eventSeq }).catch(() => {})
  }

  private setStatus(s: LiveSession, status: StoredSession['status']): void {
    this.writeState(s, { status })
  }

  // ---------- 模型配置 ----------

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
        s.modelConfigStale = this.stale(s, configuration, s.stored.thinking ?? null)
      })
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
      const mode = await this.deps.engine.switchMode(s.stored.id, modeId as PermissionMode)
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
      return { model: s.stored.model, thinking: selected, contextWindow: r.contextWindow ?? null }
    })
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
    return { ...page, toolCalls: Object.fromEntries(Object.entries(page.toolCalls).map(([key, tool]) => [key, previewToolCall(tool)])) }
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
  skills(id: string): { name: string; description: string }[] {
    const s = this.must(id)
    const expert = s.resourceExpert ?? this.deps.library.expert(s.stored.expertId)
    const preferences = this.resources.preferences(s)
    const seen = new Set<string>()
    const commands: { name: string; description: string }[] = []
    const offer = (name: string, description: string) => {
      const key = name.toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      commands.push({ name, description })
    }
    for (const skill of expert?.skills ?? []) if (skill.invokable !== false) offer(skill.name, skill.description)
    for (const skill of this.deps.library.skills) {
      if (preferences.enabled[skill.id] === true && !skill.error && skill.invokable !== false) offer(skill.commandName ?? skill.name, skill.description)
    }
    return commands
  }

  changeResources(id: string, change: ResourcePreferenceChange): Promise<SessionResourceState> {
    return this.resources.change(this.must(id), change)
  }

  // ---------- 生命周期 ----------

  async newSession(cwd: string, meta: Record<string, unknown> | null, cx: AgentContext): Promise<NewSessionResponse> {
    const { engine, store, projects, local, models, profileDir } = this.deps
    if (this.deps.closing()) throw new Error('Runtime is shutting down')
    const projectId = typeof meta?.projectId === 'string' && meta.projectId ? meta.projectId : undefined
    if (projectId) {
      const project = projects.get(projectId)
      if (!project) throw RequestError.resourceNotFound(projectId)
      if (project.cwd !== cwd) throw RequestError.invalidParams({ reason: 'project_folder_mismatch' })
    }
    // 非空的 cwd 必须是已存在的绝对目录，否则引擎会按自己的进程目录解析，之后的 realpath 只会给出难懂的 ENOENT；
    // 空字符串表示普通对话，由运行时创建默认工作区
    if (cwd.trim() && !(isAbsolute(cwd) && isDirectory(cwd))) throw RequestError.invalidParams({ reason: 'invalid_cwd' })
    const mode = (typeof meta?.mode === 'string' ? meta.mode : 'auto') as PermissionMode
    if (!MODES.some((item) => item.id === mode)) throw RequestError.invalidParams({ reason: 'unknown_permission_mode' })
    const expertId = typeof meta?.profile === 'string' && meta.profile ? meta.profile : undefined
    // 模型优先级：显式指定 > 专家的默认模型 > 全局默认
    const modelId = (typeof meta?.model === 'string' && meta.model) || (expertId ? this.expertModel(expertId) : undefined) || models.defaultId() || undefined
    const selectedThinking = meta && Object.hasOwn(meta, 'thinking') ? meta.thinking : modelId ? local.modelThinking()[modelId] : null
    const configuration = this.sessionConfig(modelId, (selectedThinking ?? null) as ModelThinking | null)
    const thinking = configuration.modelConfig.thinking
    await this.deps.ensureEngine()
    const prepared = await this.resources.prepareNew(expertId, meta?.resourceChanges)
    const { resolved, config: resourceConfig, preferences: resourcePreferences } = prepared
    let activatedId: string | undefined
    try {
      const isDefaultWorkspace = !cwd.trim()
      if (isDefaultWorkspace) {
        const workspaces = join(profileDir, 'workspaces')
        mkdirSync(workspaces, { recursive: true, mode: 0o700 })
        cwd = mkdtempSync(join(workspaces, 'chat-'))
      }
      const r = await engine.createSession({ cwd, ...configuration, permissionMode: mode, expertId, resourceConfig }).catch((error) => {
        // 只移除本次创建的空目录；如果引擎已写入文件，就保留它们。
        if (isDefaultWorkspace) {
          try {
            rmdirSync(cwd)
          } catch {}
        }
        throw error
      })
      activatedId = r.sessionId
      if (this.deps.closing()) throw new Error('Runtime is shutting down')
      if (!isDefaultWorkspace) local.setLastWorkspace(cwd)
      const now = new Date().toISOString()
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
        thinking,
        mode,
        status: 'created',
        createdAt: now,
        updatedAt: now,
        context: r.contextWindow ? { used: 0, window: r.contextWindow } : undefined,
      })
      const live = newLiveSession(stored, 'ready')
      live.modelConfigStale = this.stale(live, configuration, thinking)
      this.sessions.set(stored.id, live)
      this.deps.clients.watch(stored.id, cx)
      this.resources.adopt(live, prepared.expert, resolved, resourceConfig, r.resources)
      await this.resources.queue(live)
      return {
        sessionId: stored.id,
        modes: this.modeState(mode),
        _meta: { cwd, isDefaultWorkspace, model: modelId, thinking, expertId: r.expertId, contextWindow: r.contextWindow ?? null, ...(projectId ? { projectId } : {}) },
      }
    } catch (error) {
      if (activatedId && !this.sessions.has(activatedId)) {
        await engine.destroySession(activatedId).catch(() => {})
        this.resources.release(activatedId)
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
    catch (error) { if (!s.connectorError) throw error; this.resources.notify(s) }
    // Unavailable credentials do not prevent reading history or choosing another credential.
    // 有界回放；完整历史通过扩展方法的 cursor 分页读取。这条路径不记新事件。
    const page = this.deps.store.page(id, { limit: 100 })
    for (const m of page.messages) {
      const replay = (update: SessionUpdate, extra?: Record<string, unknown>) =>
        cx.notify(methods.client.session.update, { sessionId: id, update, _meta: { messageId: m.id, messageAt: m.at, eventSeq: page.eventSeq, replay: true, ...extra } })
      for (const part of m.parts) {
        if (part.type === 'tool_call') {
          const tool = page.toolCalls[part.toolCallId]
          if (tool) await replay(toolCallUpdate(tool, true), toolOutputMeta(tool))
        } else if (part.type === 'file') {
          await replay({ sessionUpdate: 'user_message_chunk', content: { type: 'resource_link', uri: part.uri, name: part.name } })
        } else {
          const sessionUpdate = part.type === 'thought' ? 'agent_thought_chunk' : m.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk'
          await replay({ sessionUpdate, content: { type: 'text', text: part.text } })
        }
      }
    }
    return { modes: this.modeState(s.stored.mode), _meta: { eventSeq: page.eventSeq, history: { hasMore: page.olderCursor !== null, nextCursor: page.olderCursor } } }
  }

  async closeSession(id: string): Promise<void> {
    const s = this.sessions.get(id)
    if (!s) return
    const { engine, store, clients } = this.deps
    const active = isActive(s)
    setPhase(s, 'closing')
    this.resources.onClosing(s)
    // 等待中的审批以拒绝收尾，引擎那边不会永久挂起
    await this.approvals.drain(id)
    if (s.turn?.preparing) this.finishTurn(s, { sessionId: id, stopReason: 'interrupted' })
    else if (s.turn) await engine.cancel(id).catch(() => {})
    if (active) await engine.destroySession(id).catch(() => {})
    this.resources.onClosed(s)
    if (store.hasPending(id)) this.finishTurn(s, { sessionId: id, stopReason: 'interrupted' })
    store.release(id)
    this.sessions.delete(id)
    clients.forget(id)
    for (const [source, root] of this.sourceSessions) if (root === id) this.sourceSessions.delete(source)
  }

  /** 删除会话：先按 closeSession 收尾，再让引擎删掉它自己的持久化目录。引擎不支持、起不来或删除失败只记日志，本地照删；移除账号时会连引擎目录一起清掉兜底 */
  async deleteSession(id: string): Promise<void> {
    await this.closeSession(id)
    if (this.deps.closing()) return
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

  private requestedSkill(s: LiveSession, text: string): { name: string; ids: string[] } | undefined {
    const match = /^\s*\/([^\s/\\]+)(?:\s|$)/u.exec(text)
    if (!match) return
    const name = match[1].toLowerCase()
    const fixed = s.resourceExpert?.skills.find(skill => skill.name.toLowerCase() === name)
    if (fixed) {
      if (fixed.invokable === false) throw new Error('此技能不能直接使用：' + fixed.name)
      return { name: fixed.name, ids: [] }
    }
    const candidates = this.deps.library.skills.filter(skill => (skill.commandName ?? skill.name).toLowerCase() === name)
    if (!candidates.length) return
    const preferences = this.resources.preferences(s)
    const selected = candidates.filter(skill => preferences.enabled[skill.id] === true && !skill.error && skill.invokable !== false)
    if (!selected.length) throw new Error('技能未启用或暂不可用：' + match[1])
    return { name: selected[0].commandName ?? selected[0].name, ids: selected.map(skill => skill.id) }
  }

  /** Resource preparation is asynchronous; an explicit slash must not fall through as ordinary text. */
  private async waitForRequestedSkill(s: LiveSession, text: string, signal: AbortSignal): Promise<void> {
    const { engine } = this.deps
    const deadline = Date.now() + 20_000
    while (true) {
      signal.throwIfAborted()
      const skill = this.requestedSkill(s, text)
      if (!skill) throw new Error('技能已变化，请重新选择')
      const available = await engine.listSkills(s.stored.id)
      signal.throwIfAborted()
      const current = this.requestedSkill(s, text)
      if (!current || current.name !== skill.name || JSON.stringify(current.ids) !== JSON.stringify(skill.ids)) continue
      if (available.some(item => item.name.toLowerCase() === skill.name.toLowerCase())) return
      const snapshot = await engine.listResources(s.stored.id)
      signal.throwIfAborted()
      const records = snapshot.items.filter(item => item.kind === 'skill' && (skill.ids.includes(item.id) || item.source === 'active_expert' && item.name === skill.name))
      if (records.length && records.every(item => item.status === 'failed' || item.status === 'disabled' || item.reason === 'workflow_internal')) throw new Error('技能暂不可用：' + skill.name)
      if (Date.now() >= deadline) throw new Error('技能仍在准备，请稍后重试：' + skill.name)
      await delay(30, undefined, { signal })
    }
  }

  async prompt(id: string, blocks: ContentBlock[], cx: AgentContext): Promise<PromptResponse> {
    const { engine, store, resources } = this.deps
    const s = this.must(id)
    if (s.turn || store.hasPending(id)) throw RequestError.invalidRequest('session is busy')
    await this.ensureActive(s)
    if (s.connectorError) throw new Error(s.connectorError)
    this.watch(s, cx)

    const text = blocks
      .map((b) => (b.type === 'text' ? b.text : b.type === 'resource_link' && !b.uri.startsWith('file:') ? `@${b.uri}` : ''))
      .filter(Boolean)
      .join('\n')
    const attachments = blocks
      .filter((b) => b.type === 'resource_link' && b.uri.startsWith('file:'))
      .map((b) => ({ path: fileURLToPath((b as { uri: string }).uri), name: (b as { name: string }).name }))
    if (!text.trim() && !attachments.length) throw RequestError.invalidParams({ reason: 'empty_prompt' })
    if (resources && !resources.rulesReady()) throw new Error('规则尚未加载，请刷新配置后重试')
    const ruleError = this.resources.ruleProblem(s)
    if (ruleError) throw new Error(ruleError)
    const invocation = this.requestedSkill(s, text)

    if (s.turn || store.hasPending(id)) throw RequestError.invalidRequest('session is busy')
    s.streamed = ''

    return new Promise<PromptResponse>((resolve, reject) => {
      const turn: ActiveTurn = { resolve, reject, preparing: attachments.length || invocation ? new AbortController() : undefined }
      s.turn = turn
      if (s.phase === 'ready') setPhase(s, 'running')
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
          const resourceError = s.resourceError ?? s.connectorError ?? this.resources.ruleProblem(s)
          if (resourceError) throw new Error(resourceError)
          delete turn.preparing
          submitted = true
          await engine.sendMessage(id, prepared ? attachmentMessage(text, prepared.references) : text)
        } finally {
          if (!submitted) await prepared?.discard()
        }
      })().catch((err: Error) => {
        if (s.turn === turn) this.finishTurn(s, { sessionId: id, stopReason: 'error', error: err.message })
      })
    })
  }

  async cancel(id: string): Promise<void> {
    const s = this.sessions.get(id)
    if (!s?.turn) return
    if (s.turn.preparing) {
      this.finishTurn(s, { sessionId: s.stored.id, stopReason: 'interrupted' })
      return
    }
    await this.deps.engine.cancel(s.stored.id)
  }

  private finishTurn(s: LiveSession, info: EngineTurnStopped): void {
    if (this.restartPending) queueMicrotask(() => void this.applyConfigChange())
    const turn = s.turn
    turn?.preparing?.abort()
    s.turn = null
    // 子代理会话只活在一轮里：轮次结束就忘掉它们到根会话的映射，长会话不会越积越多
    for (const [source, root] of this.sourceSessions) if (root === s.stored.id && source !== root) this.sourceSessions.delete(source)
    if (s.phase === 'running') setPhase(s, 'ready')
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
    this.deps.store.flush(s.stored.id)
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
