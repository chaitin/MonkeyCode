import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { EngineMessage, ModelThinking, ResourceSnapshot } from '@monkeyai/protocol'
import type {
  Engine,
  EngineCreateSessionParams,
  EngineEvents,
  EngineInfo,
  EngineSession,
  EngineTurnStopped,
  PermissionMode,
  EngineAnswer,
  EngineQuestion,
  EngineExpertCard,
  EngineModelConfig,
  EngineExchange,
  EngineResourceConfig,
  EngineTask,
} from '../types.ts'
import { EngineRpcError, EngineTimeoutError, NdjsonRpc, type LateReply } from './rpc.ts'
import { materializeSettings } from './settings.ts'

// ohmyagent 引擎适配器：拉起 `ohmyagent --stdio`，把它的 JSON-RPC 方法和通知映射到 Engine 接口。

export interface OhmyagentOptions {
  /** 二进制路径；缺省按 MONKEYAI_OHMYAGENT_BIN → PATH → ~/.local/bin → ~/go/bin 查找 */
  bin?: string
  /** Command prefix arguments, e.g. a Node-based stdio transport fixture. */
  args?: string[]
  /** 账号的 profile 目录；引擎数据目录是 <profileDir>/runtime/ohmyagent */
  profileDir: string
  /** 进程级默认权限模式 */
  permissionMode?: PermissionMode
  readyTimeoutMs?: number
  /** 创建或恢复会话的等待上限；缺省新建 SLOW_TIMEOUT_MS、恢复 RESUME_TIMEOUT_MS，测试用短值复现超时 */
  createTimeoutMs?: number
  /** 引擎可访问的额外目录（设置页的工作区授权） */
  additionalDirectories?: () => string[]
  /** 额外注入引擎子进程的环境变量；测试用假引擎的剧本开关走这里，生产不传 */
  env?: NodeJS.ProcessEnv
}

const READY_TIMEOUT_MS = 20_000
/** 取消、销毁、切模式、审批回复：引擎假死时不能拖住关停和界面 */
const QUICK_TIMEOUT_MS = 5_000
/** 新建会话、资源更新与查询：可能要准备资源包，给得宽一些；发消息不设超时，靠取消结束。新建不能再宽：NEW_SESSION_PREPARATION_MS 的账是按它算的 */
const SLOW_TIMEOUT_MS = 30_000
/**
 * 恢复会话：要重建上下文、拉起 MCP 子进程、和连接器握手，网络慢时远不止 30 秒。
 * 调用方是队列的后台派发或有 180 秒预算的设置请求，等得起；超时放弃后迟到建成的实例由 abandonCreate 销毁。
 */
const RESUME_TIMEOUT_MS = 120_000
/** 手动压缩要跑一次完整的摘要模型调用；超时后取消，免得引擎一直把会话标成忙 */
const COMPACT_TIMEOUT_MS = 180_000
/** 引擎自身 shutdownGrace 是 5s，宿主预算要严格大于它；连同会话收尾必须在宿主强杀（10s）前完成 */
const STOP_TIMEOUT_MS = 6_000

export function findOhmyagentBin(explicit?: string): string {
  const candidates = [
    explicit,
    process.env.MONKEYAI_OHMYAGENT_BIN,
    ...(process.env.PATH ?? '').split(delimiter).map((d) => join(d, process.platform === 'win32' ? 'ohmyagent.exe' : 'ohmyagent')),
    join(homedir(), '.local', 'bin', 'ohmyagent'),
    join(homedir(), 'go', 'bin', 'ohmyagent'),
  ].filter((p): p is string => Boolean(p))
  for (const c of candidates) if (existsSync(c)) return c
  throw new Error('找不到 ohmyagent 可执行文件：设置 MONKEYAI_OHMYAGENT_BIN 或放到 PATH 里')
}

export class OhmyagentEngine implements Engine {
  info: EngineInfo | null = null
  readonly engineDir: string
  readonly bin: string
  private readonly opts: OhmyagentOptions
  private rpc: NdjsonRpc | null = null
  private emitter = new EventEmitter()
  private interactions = new Map<string, string>()
  private snapshots = new Map<string, ResourceSnapshot>()
  /**
   * 超时放弃、但引擎可能还在建的会话：id → 那次创建收尾（迟到建成的实例已销毁）。
   * 不清掉它，下一次 resume 同一个 id 就会撞上引擎的 "Session already active"，而且直到引擎重启都撞。
   */
  private abandonedCreates = new Map<string, Promise<void>>()

  constructor(opts: OhmyagentOptions) {
    this.opts = opts
    this.bin = findOhmyagentBin(opts.bin)
    this.engineDir = join(opts.profileDir, 'runtime', 'ohmyagent')
    this.materialize()
  }

  /** 每次启动前重新把 profile 里的配置物化成 settings.json，设置页改完重启引擎即生效 */
  private materialize(): void {
    materializeSettings(this.opts.profileDir, this.opts.permissionMode ?? 'auto', this.opts.additionalDirectories?.() ?? [])
  }

  on<K extends keyof EngineEvents>(event: K, listener: EngineEvents[K]): void {
    this.emitter.on(event, listener as (...args: unknown[]) => void)
  }
  off<K extends keyof EngineEvents>(event: K, listener: EngineEvents[K]): void {
    this.emitter.off(event, listener as (...args: unknown[]) => void)
  }
  private emit<K extends keyof EngineEvents>(event: K, ...args: Parameters<EngineEvents[K]>): void {
    this.emitter.emit(event, ...args)
  }

  async start(): Promise<EngineInfo> {
    this.materialize()
    this.snapshots.clear()
    const env: NodeJS.ProcessEnv = { ...process.env, ...this.opts.env, OHMYAGENT_CONFIG_DIR: this.engineDir }
    // 运行时自己的凭据不能进入引擎及它拉起的工具子进程（不变量 5）；stdio 宿主用环境变量传它们。
    for (const name of ['MONKEYAI_DATA_KEY', 'MONKEYAI_ACCESS_TOKEN', 'MONKEYAI_MEDIA_API_KEY', 'MONKEYAI_MEDIA_BASE_URL']) delete env[name]
    const rpc = new NdjsonRpc({ bin: this.bin, args: [...(this.opts.args ?? []), '--stdio'], env })
    this.rpc = rpc
    rpc.on('exchange', (exchange: EngineExchange) => { if (this.rpc === rpc) this.emit('message', exchange) })
    rpc.on('stderr', (line: string) => this.emit('log', line))
    rpc.on('exit', (code: number | null) => {
      if (this.rpc !== rpc) return
      this.rpc = null
      this.interactions.clear()
      this.snapshots.clear()
      this.abandonedCreates.clear()
      this.info = null
      this.emit('exit', code)
    })
    rpc.on('notification', (method: string, params: Record<string, unknown>, message: EngineMessage) => {
      if (this.rpc !== rpc) return
      if (method === 'system/ready') return
      // Resource state has its own channel; it is not conversation history.
      if (method !== 'session/resources/changed' && typeof params?.session_id === 'string') this.emit('message', { sessionId: params.session_id, direction: 'in', message })
      this.dispatch(method, params)
    })

    const info = await new Promise<EngineInfo>((resolve, reject) => {
      const timer = setTimeout(() => {
        // 卡在启动的进程不能留成孤儿，也不能被下一次 start 的引用覆盖
        if (this.rpc === rpc) this.rpc = null
        rpc.kill()
        reject(new Error('engine ready timeout'))
      }, this.opts.readyTimeoutMs ?? READY_TIMEOUT_MS)
      const onNotification = (method: string, params: Record<string, unknown>) => {
        if (method !== 'system/ready') return
        clearTimeout(timer)
        rpc.off('notification', onNotification)
        resolve({
          name: 'ohmyagent',
          version: String(params.version ?? ''),
          protocolVersion: String(params.protocolVersion ?? ''),
          capabilities: (params.capabilities as string[]) ?? [],
        })
      }
      rpc.on('notification', onNotification)
      rpc.once('exit', (code: number | null) => {
        clearTimeout(timer)
        reject(new Error(`engine exited before ready (code ${code})`))
      })
    })
    this.info = info
    return info
  }

  async stop(): Promise<void> {
    const rpc = this.rpc
    if (!rpc) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        rpc.kill()
        resolve()
      }, STOP_TIMEOUT_MS)
      rpc.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      rpc.close()
    })
  }

  private dispatch(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case 'session/resources/changed': {
        const id = String(params.session_id)
        const snapshot = this.rememberResources(id, params as unknown as ResourceSnapshot)
        this.emit('resourcesChanged', id, snapshot)
        break
      }
      case 'event/stream':
        this.emit('event', params as never)
        break
      case 'permission/request':
        this.interactions.set(String(params.request_id), String(params.session_id))
        this.emit('permission', {
          requestId: String(params.request_id),
          sessionId: String(params.session_id),
          toolCallId: params.tool_call_id ? String(params.tool_call_id) : undefined,
          tool: String(params.tool),
          input: params.input,
        })
        break
      case 'question/request':
        this.interactions.set(String(params.request_id), String(params.session_id))
        this.emit('question', { requestId: String(params.request_id), sessionId: String(params.session_id), questions: (params.questions as EngineQuestion[]) ?? [] })
        break
      case 'permission/cancelled':
      case 'question/cancelled':
        this.emit('requestCancelled', { requestId: String(params.request_id), sessionId: String(params.session_id), reason: String(params.reason) })
        break
      case 'turn/started':
        this.emit('turnStarted', { sessionId: String(params.session_id), source: String(params.source) })
        break
      case 'turn/stopped':
        this.emit('turnStopped', {
          sessionId: String(params.session_id),
          stopReason: params.stop_reason as EngineTurnStopped['stopReason'],
          error: params.error as string | undefined,
          usage: params.usage as EngineTurnStopped['usage'],
          contextUsed: params.context_used as number | undefined,
          contextWindow: params.context_window as number | undefined,
        })
        break
      case 'events/dropped':
        this.emit('dropped', Number(params.count ?? 0))
        break
      default:
        this.emit('log', `unknown notification: ${method}`)
    }
  }

  private get live(): NdjsonRpc {
    if (!this.rpc) throw new Error('engine is not running')
    return this.rpc
  }

  async createSession(params: EngineCreateSessionParams): Promise<EngineSession> {
    if (!this.info?.capabilities.includes('sessionResources')) throw new Error('引擎不支持会话资源配置，请重新构建最新版 OhMyAgent')
    const timeoutMs = this.opts.createTimeoutMs ?? (params.resume ? RESUME_TIMEOUT_MS : SLOW_TIMEOUT_MS)
    // 调用方指定了 id（resume 或预生成）时，上一次超时放弃的创建可能还在引擎里跑：先等它收尾，否则必撞 "Session already active"
    const id = params.resume ?? params.sessionId
    if (id) await this.settleAbandonedCreate(id)
    const rpc = this.live
    let late: ((reply: LateReply) => void) | undefined
    const lateReply = new Promise<LateReply>((resolve) => { late = resolve })
    try {
      const r = await rpc.call<{ session_id: string; model: string; context_window?: number; resumed?: boolean; expert_id?: string; resources: ResourceSnapshot }>('session/create', {
        ...(params.sessionId ? { session_id: params.sessionId } : {}),
        // resume 也要带上 cwd：引擎自己记着这个会话当初的目录，不覆盖的话项目换了文件夹之后它还会回到旧路径
        ...(params.resume ? { resume: params.resume } : {}),
        ...(params.cwd ? { cwd: params.cwd } : {}),
        ...(params.model ? { model: params.model } : {}),
        ...(params.permissionMode ? { permission_mode: params.permissionMode } : {}),
        ...(params.modelConfig ? { model_config: params.modelConfig } : {}),
        resource_config: params.resourceConfig,
        ...(params.preloadTools?.length ? { preload_tools: [...new Set(params.preloadTools)] } : {}),
        ...(params.expertId ? { expert_id: params.expertId } : {}),
        interactive: true,
        execution_mode: 'interactive',
      }, undefined, { timeoutMs, onLate: late })
      return { sessionId: r.session_id, model: r.model, contextWindow: r.context_window, resumed: r.resumed, expertId: r.expert_id, resources: this.rememberResources(r.session_id, r.resources) }
    } catch (error) {
      if (error instanceof EngineTimeoutError) this.abandonCreate(rpc, id, lateReply)
      throw error
    }
  }

  /**
   * 超时放弃的创建不能就此不管：引擎迟早会建成，运行时却已经把这个会话当作没激活（或压根不知道它）。
   * 迟到的成功回复一到就销毁那个实例，让"运行时没激活 ⇒ 引擎里没有"重新成立。
   * 只对产生这条回复的进程做：引擎换了进程，那个实例已经随旧进程没了，新进程里同 id 的实例是别人的。
   */
  private abandonCreate(rpc: NdjsonRpc, id: string | undefined, lateReply: Promise<LateReply>): void {
    const task: Promise<void> = lateReply
      .then(async (reply) => {
        if (reply.error || this.rpc !== rpc) return
        const sessionId = id ?? (reply.result as { session_id?: unknown } | undefined)?.session_id
        if (typeof sessionId !== 'string' || !sessionId) return
        this.emit('log', `session/create for ${sessionId} answered after the runtime gave up; destroying the stray instance`)
        await this.destroySession(sessionId).catch((error: unknown) => this.emit('log', `stray session ${sessionId} could not be destroyed: ${String(error)}`))
      })
      .finally(() => { if (id && this.abandonedCreates.get(id) === task) this.abandonedCreates.delete(id) })
    if (id) this.abandonedCreates.set(id, task)
  }

  /**
   * 等上一次放弃的创建收尾。上限不用整个恢复预算：那次已经等过一整个预算还没好，多等只是把错误推迟。
   * 等不到就明说，比撞上 "Session already active" 强——那句话看起来像会话在跑，其实什么都没跑。
   */
  private async settleAbandonedCreate(id: string): Promise<void> {
    const pending = this.abandonedCreates.get(id)
    if (!pending) return
    const waitMs = Math.min(this.opts.createTimeoutMs ?? RESUME_TIMEOUT_MS, SLOW_TIMEOUT_MS)
    let timer: NodeJS.Timeout | undefined
    const settled = await Promise.race([
      pending.then(() => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), waitMs) }),
    ]).finally(() => clearTimeout(timer))
    if (!settled) throw new Error('引擎仍在恢复这个会话，请稍后重试')
  }

  async prepareSession(): Promise<{ sessionId: string }> {
    if (!this.info?.capabilities.includes('session/generate_id')) throw new EngineRpcError(-32601, '引擎不支持预生成会话 ID，请更新引擎')
    const result = await this.live.call<{ session_id: string }>('session/generate_id', {}, undefined, { timeoutMs: QUICK_TIMEOUT_MS })
    return { sessionId: result.session_id }
  }

  private rememberResources(id: string, value: ResourceSnapshot): ResourceSnapshot {
    const previous = this.snapshots.get(id)
    if (previous && previous.state_version >= value.state_version) return previous
    const snapshot: ResourceSnapshot = { revision: value.revision, state_version: value.state_version, items: value.items, ...(value.capability_index ? { capability_index: value.capability_index } : {}) }
    this.snapshots.set(id, snapshot)
    return snapshot
  }

  async updateResources(sessionId: string, resourceConfig: EngineResourceConfig): Promise<void> {
    await this.live.call('session/resources/update', { session_id: sessionId, resource_config: resourceConfig }, undefined, { timeoutMs: SLOW_TIMEOUT_MS })
  }

  async listResources(sessionId: string): Promise<ResourceSnapshot> {
    const snapshot = await this.live.call<ResourceSnapshot>('session/resources/list', { session_id: sessionId }, undefined, { timeoutMs: SLOW_TIMEOUT_MS })
    return this.rememberResources(sessionId, snapshot)
  }

  async listSkills(sessionId: string): Promise<{ name: string; description: string }[]> {
    const result = await this.live.call<{ skills: { name: string; description: string }[] }>('skill/list', { session_id: sessionId }, undefined, { timeoutMs: SLOW_TIMEOUT_MS })
    return result.skills.map(({ name, description }) => ({ name, description }))
  }

  async sendMessage(sessionId: string, message: string): Promise<void> {
    await this.live.call('session/sendMessage', { session_id: sessionId, message }, sessionId)
  }

  async steer(sessionId: string, message: string): Promise<void> {
    if (!this.info?.capabilities.includes('session/steer')) throw new EngineRpcError(-32601, '引擎不支持立即发送，请更新引擎')
    await this.live.call('session/steer', { session_id: sessionId, message }, sessionId)
  }

  async cancel(sessionId: string): Promise<{ stopped: boolean }> {
    const r = await this.live.call<{ stopped: boolean }>('cancel', { session_id: sessionId }, sessionId, { timeoutMs: QUICK_TIMEOUT_MS })
    return { stopped: Boolean(r.stopped) }
  }

  async destroySession(sessionId: string): Promise<void> {
    await this.live.call('session/destroy', { session_id: sessionId }, sessionId, { timeoutMs: QUICK_TIMEOUT_MS })
    this.snapshots.delete(sessionId)
  }

  /** 永久删除引擎自己的会话目录（transcript、会话技能、cron 任务和索引）；活动实例由引擎先停再删。请求不记进会话事件，目录马上就没了 */
  async deleteSession(sessionId: string): Promise<boolean> {
    if (!this.info?.capabilities.includes('sessionDelete')) return false
    await this.live.call('session/delete', { session_id: sessionId }, undefined, { timeoutMs: SLOW_TIMEOUT_MS })
    this.snapshots.delete(sessionId)
    return true
  }

  async switchMode(sessionId: string, mode: PermissionMode): Promise<PermissionMode> {
    const r = await this.live.call<{ permission_mode: PermissionMode }>('session/switchMode', { session_id: sessionId, permission_mode: mode }, sessionId, { timeoutMs: QUICK_TIMEOUT_MS })
    return r.permission_mode
  }

  async switchModel(sessionId: string, model: string, modelConfig?: EngineModelConfig): Promise<{ model: string; contextWindow?: number }> {
    const r = await this.live.call<{ model: string; context_window?: number }>('session/switchModel', {
      session_id: sessionId,
      model,
      ...(modelConfig ? { model_config: modelConfig } : {}),
    }, undefined, { timeoutMs: SLOW_TIMEOUT_MS })
    return { model: r.model, contextWindow: r.context_window }
  }

  async compact(sessionId: string): Promise<{ contextUsed?: number; contextWindow?: number }> {
    if (!this.info?.capabilities.includes('session/compact')) throw new EngineRpcError(-32601, '引擎不支持压缩上下文，请更新引擎')
    try {
      const r = await this.live.call<{ context_used?: number; context_window?: number }>('session/compact', { session_id: sessionId }, sessionId, { timeoutMs: COMPACT_TIMEOUT_MS })
      return { contextUsed: r.context_used, contextWindow: r.context_window }
    } catch (error) {
      // 引擎在压缩期间把会话标成运行中；等不到结果就取消，让它回到空闲
      if (error instanceof EngineTimeoutError) await this.cancel(sessionId).catch(() => {})
      throw error
    }
  }

  /** 引擎的 RuntimeTaskInfo：进程运行中 result 是已捕获的输出，终态是完整结果 */
  async getTask(sessionId: string, taskId: string): Promise<EngineTask> {
    if (!this.info?.capabilities.includes('taskControl')) throw new EngineRpcError(-32601, '引擎不支持任务查询，请更新引擎')
    const r = await this.live.call<{ task_id: string; task_type: string; status: string; subject?: string; description?: string; result?: string; started_at?: number; finished_at?: number; exit_code?: number | null }>(
      'task/get', { session_id: sessionId, task_id: taskId }, undefined, { timeoutMs: QUICK_TIMEOUT_MS })
    return {
      id: r.task_id, type: r.task_type === 'agent' ? 'agent' : 'process', status: r.status, subject: r.subject, description: r.description, result: r.result,
      startedAt: r.started_at, finishedAt: r.finished_at, ...(typeof r.exit_code === 'number' ? { exitCode: r.exit_code } : {}),
    }
  }

  async cancelTask(sessionId: string, taskId: string): Promise<{ stopped: boolean }> {
    if (!this.info?.capabilities.includes('taskControl')) throw new EngineRpcError(-32601, '引擎不支持停止任务，请更新引擎')
    const r = await this.live.call<{ stopped?: boolean }>('task/cancel', { session_id: sessionId, task_id: taskId }, undefined, { timeoutMs: QUICK_TIMEOUT_MS })
    return { stopped: Boolean(r.stopped) }
  }

  async cancelSubagent(sessionId: string, agentId: string): Promise<{ stopped: boolean }> {
    if (!this.info?.capabilities.includes('subagentControl')) throw new EngineRpcError(-32601, '引擎不支持停止子代理，请更新引擎')
    const r = await this.live.call<{ stopped?: boolean }>('subagent/cancel', { session_id: sessionId, agent_id: agentId }, undefined, { timeoutMs: QUICK_TIMEOUT_MS })
    return { stopped: Boolean(r.stopped) }
  }

  async setThinking(sessionId: string, thinking: ModelThinking): Promise<ModelThinking> {
    const r = await this.live.call<ModelThinking>('session/setThinking', { session_id: sessionId, enabled: thinking.enabled, effort: thinking.effort ?? '' }, sessionId, { timeoutMs: QUICK_TIMEOUT_MS })
    return { enabled: r.enabled, ...(r.effort ? { effort: r.effort } : {}) }
  }

  async listExperts(cwd?: string): Promise<EngineExpertCard[]> {
    if (!this.info?.capabilities.includes('expert/list')) return []
    const r = await this.live.call<{ experts: EngineExpertCard[] }>('expert/list', cwd ? { cwd } : {}, undefined, { timeoutMs: SLOW_TIMEOUT_MS })
    return r.experts ?? []
  }

  async listSessions(): Promise<{ id: string; cwd?: string; model?: string; lastActive?: number; summary?: string }[]> {
    if (!this.info?.capabilities.includes('sessionQuery')) return []
    const r = await this.live.call<{ sessions: { id: string; cwd?: string; model?: string; last_active?: number; summary?: string }[] }>('session/list', {}, undefined, { timeoutMs: SLOW_TIMEOUT_MS })
    return r.sessions.map((s) => ({ id: s.id, cwd: s.cwd, model: s.model, lastActive: s.last_active, summary: s.summary }))
  }

  async respondPermission(requestId: string, approved: boolean, remember = false): Promise<void> {
    try {
      await this.live.call('permission/respond', { request_id: requestId, approved, ...(remember && approved ? { remember: true } : {}) }, this.interactions.get(requestId), { timeoutMs: QUICK_TIMEOUT_MS })
    } finally {
      this.interactions.delete(requestId)
    }
  }

  async respondQuestion(requestId: string, answers: EngineAnswer[], cancelled = false): Promise<void> {
    try {
      await this.live.call('question/respond', { request_id: requestId, ...(cancelled ? { cancelled: true } : { answers }) }, this.interactions.get(requestId), { timeoutMs: QUICK_TIMEOUT_MS })
    } finally {
      this.interactions.delete(requestId)
    }
  }
}
