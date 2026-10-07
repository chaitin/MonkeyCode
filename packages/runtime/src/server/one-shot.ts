import { methods, RequestError, type AgentContext, type PromptResponse } from '@agentclientprotocol/sdk'
import type { Engine, EngineCreateSessionParams, EngineEvent, EngineTurnStopped } from '../engines/types.ts'
import { translateEngineEvent } from './engine-events.ts'

// 一次性会话（docs/RUNTIME-ARCHITECTURE.md 4.5）：session/new 带 _meta.runOnce。
// 不写会话记录、不进 session/list；只跑一轮，轮次结束即在引擎里删除；session/update 只发给创建它的连接。
// 引擎对不认识的会话一律拒绝审批、取消提问，所以调用方应以免审批模式创建（设计能力的分层抠图就是这样）。

const TURN_TIMEOUT_MS = 10 * 60_000

interface OneShot {
  client: AgentContext
  streamed: string
  started: boolean
  finish?: (info: EngineTurnStopped) => void
}

export class OneShotSessions {
  private readonly engine: Engine
  private readonly log: (line: string) => void
  private readonly sessions = new Map<string, OneShot>()

  constructor(engine: Engine, log: (line: string) => void) {
    this.engine = engine
    this.log = log
    engine.on('event', ev => this.onEvent(ev))
    engine.on('turnStopped', info => this.sessions.get(info.sessionId)?.finish?.(info))
    engine.on('exit', () => {
      for (const [id, session] of this.sessions) session.finish?.({ sessionId: id, stopReason: 'interrupted', error: 'engine exited' })
      this.sessions.clear()
    })
  }

  has(id: string): boolean {
    return this.sessions.has(id)
  }

  async create(params: EngineCreateSessionParams, client: AgentContext): Promise<string> {
    const created = await this.engine.createSession(params)
    this.sessions.set(created.sessionId, { client, streamed: '', started: false })
    return created.sessionId
  }

  /** 跑唯一的一轮；结束后（无论成败）删除引擎里的会话 */
  async prompt(id: string, text: string, client: AgentContext): Promise<PromptResponse> {
    const session = this.sessions.get(id)
    if (!session) throw RequestError.resourceNotFound(id)
    if (session.started) throw RequestError.invalidRequest({ reason: 'run_once_session_used' })
    session.started = true
    session.client = client
    try {
      const stopped = await new Promise<EngineTurnStopped>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('run_once_timeout')), TURN_TIMEOUT_MS)
        session.finish = info => { clearTimeout(timer); resolve(info) }
        this.engine.sendMessage(id, text).catch(error => { clearTimeout(timer); reject(error) })
      })
      if (stopped.stopReason === 'error') throw new Error(stopped.error || 'run_once_failed')
      return { stopReason: stopped.stopReason === 'interrupted' ? 'cancelled' : stopped.stopReason === 'max_turns' ? 'max_turn_requests' : stopped.stopReason === 'output_limit' ? 'max_tokens' : 'end_turn' }
    } finally {
      await this.release(id)
    }
  }

  /** 创建它的连接断开：还没跑或正在跑的一并收掉 */
  releaseOrphans(alive: (client: AgentContext) => boolean): void {
    for (const [id, session] of this.sessions) if (!alive(session.client)) {
      session.finish?.({ sessionId: id, stopReason: 'interrupted', error: 'client disconnected' })
      void this.cancel(id).then(() => this.release(id))
    }
  }

  cancel(id: string): Promise<unknown> {
    return this.engine.cancel(id).catch(() => undefined)
  }

  /** 创建它的连接断开、或调用方放弃：不再需要它 */
  async release(id: string): Promise<void> {
    if (!this.sessions.delete(id)) return
    const deleted = await this.engine.deleteSession(id).catch(() => false)
    if (!deleted) await this.engine.destroySession(id).catch(error => this.log(`run-once session ${id} not destroyed: ${String(error)}`))
  }

  private onEvent(ev: EngineEvent): void {
    const session = this.sessions.get(ev.session_id)
    if (!session || ev.type === 'user_message') return
    const outcome = translateEngineEvent(ev, { id: ev.session_id, get streamed() { return session.streamed }, set streamed(value: string) { session.streamed = value }, updatedAt: new Date().toISOString() }, () => undefined)
    for (const update of outcome.updates) void session.client.notify(methods.client.session.update, { sessionId: ev.session_id, update }).catch(() => {})
  }
}
