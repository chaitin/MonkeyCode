import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type {
  Engine,
  EngineCreateSessionParams,
  EngineEvents,
  EngineInfo,
  EngineSession,
  EngineTurnStopped,
  PermissionMode,
} from '../types.ts'
import { NdjsonRpc } from './rpc.ts'
import { materializeSettings, resolveModels, type ModelsSource } from './settings.ts'

// ohmyagent 引擎适配器：拉起 `ohmyagent --stdio`，把它的 JSON-RPC 方法和通知映射到 Engine 接口。

export interface OhmyagentOptions {
  /** 二进制路径；缺省按 MONKEYAI_OHMYAGENT_BIN → PATH → ~/.local/bin → ~/go/bin 查找 */
  bin?: string
  /** 账号的 profile 目录；引擎数据目录是 <profileDir>/runtime/ohmyagent */
  profileDir: string
  /** 进程级默认权限模式 */
  permissionMode?: PermissionMode
  readyTimeoutMs?: number
}

const READY_TIMEOUT_MS = 20_000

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
  modelsSource: ModelsSource = 'none'
  readonly engineDir: string
  private readonly bin: string
  private readonly opts: OhmyagentOptions
  private rpc: NdjsonRpc | null = null
  private emitter = new EventEmitter()

  constructor(opts: OhmyagentOptions) {
    this.opts = opts
    this.bin = findOhmyagentBin(opts.bin)
    const { config, source } = resolveModels(opts.profileDir)
    this.modelsSource = source
    this.engineDir = materializeSettings(opts.profileDir, config, opts.permissionMode ?? 'auto')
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
    const env: NodeJS.ProcessEnv = { ...process.env, OHMYAGENT_CONFIG_DIR: this.engineDir }
    const rpc = new NdjsonRpc({ bin: this.bin, args: ['--stdio'], env })
    this.rpc = rpc
    rpc.on('stderr', (line: string) => this.emit('log', line))
    rpc.on('exit', (code: number | null) => {
      this.rpc = null
      this.emit('exit', code)
    })

    const info = await new Promise<EngineInfo>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('engine ready timeout')), this.opts.readyTimeoutMs ?? READY_TIMEOUT_MS)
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
    rpc.on('notification', (method: string, params: Record<string, unknown>) => this.dispatch(method, params))
    return info
  }

  async stop(): Promise<void> {
    const rpc = this.rpc
    if (!rpc) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        rpc.kill()
        resolve()
      }, 8_000) // 引擎自身 shutdownGraceMs 是 5s，宿主预算要严格大于它
      rpc.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      rpc.close()
    })
  }

  private dispatch(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case 'event/stream':
        this.emit('event', params as never)
        break
      case 'permission/request':
        this.emit('permission', {
          requestId: String(params.request_id),
          sessionId: String(params.session_id),
          toolCallId: params.tool_call_id ? String(params.tool_call_id) : undefined,
          tool: String(params.tool),
          input: params.input,
        })
        break
      case 'question/request':
        this.emit('question', { requestId: String(params.request_id), sessionId: String(params.session_id), questions: (params.questions as unknown[]) ?? [] })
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
    const r = await this.live.call<{ session_id: string; model: string; context_window?: number; resumed?: boolean }>('session/create', {
      ...(params.resume ? { resume: params.resume } : { cwd: params.cwd }),
      ...(params.model ? { model: params.model } : {}),
      ...(params.permissionMode ? { permission_mode: params.permissionMode } : {}),
      interactive: true,
      execution_mode: 'interactive',
    })
    return { sessionId: r.session_id, model: r.model, contextWindow: r.context_window, resumed: r.resumed }
  }

  async sendMessage(sessionId: string, message: string, mentions?: { type: 'file'; path: string }[]): Promise<void> {
    await this.live.call('session/sendMessage', { session_id: sessionId, message, ...(mentions?.length ? { mentions } : {}) })
  }

  async cancel(sessionId: string): Promise<{ stopped: boolean }> {
    const r = await this.live.call<{ stopped: boolean }>('cancel', { session_id: sessionId })
    return { stopped: Boolean(r.stopped) }
  }

  async destroySession(sessionId: string): Promise<void> {
    await this.live.call('session/destroy', { session_id: sessionId })
  }

  async switchMode(sessionId: string, mode: PermissionMode): Promise<PermissionMode> {
    const r = await this.live.call<{ permission_mode: PermissionMode }>('session/switchMode', { session_id: sessionId, permission_mode: mode })
    return r.permission_mode
  }

  async switchModel(sessionId: string, model: string): Promise<{ model: string; contextWindow?: number }> {
    const r = await this.live.call<{ model: string; context_window?: number }>('session/switchModel', { session_id: sessionId, model })
    return { model: r.model, contextWindow: r.context_window }
  }

  async listSessions(): Promise<{ id: string; cwd?: string; model?: string; lastActive?: number; summary?: string }[]> {
    if (!this.info?.capabilities.includes('sessionQuery')) return []
    const r = await this.live.call<{ sessions: { id: string; cwd?: string; model?: string; last_active?: number; summary?: string }[] }>('session/list', {})
    return r.sessions.map((s) => ({ id: s.id, cwd: s.cwd, model: s.model, lastActive: s.last_active, summary: s.summary }))
  }

  async respondPermission(requestId: string, approved: boolean, remember = false): Promise<void> {
    await this.live.call('permission/respond', { request_id: requestId, approved, ...(remember && approved ? { remember: true } : {}) })
  }

  async respondQuestion(requestId: string, answers: unknown[], cancelled = false): Promise<void> {
    await this.live.call('question/respond', { request_id: requestId, ...(cancelled ? { cancelled: true } : { answers }) })
  }
}
