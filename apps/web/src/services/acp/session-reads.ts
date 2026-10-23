/**
 * [INPUT]: 依赖会话读取协商、可信端点、统一 HTTP 请求与结构化诊断。
 * [OUTPUT]: 本机沿用 ACP，远程读取会话正文；请求标识串联两端日志。
 * [POS]: 大会话正文的传输协调器；断线取消在途读取，迟到结果不进入新目标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { SessionReadDiagnostic } from '@monkeyai/host-bridge'
import { ErrorCode, type RuntimeEndpoint } from '@monkeyai/protocol'
import { readRuntimeResult, RUNTIME_READ_MAX_BYTES } from '@/services/host/runtime-read'
import { sessionReadDiagnostics } from './session-read-diagnostics'

interface Connection { agent: ClientContext; endpoint: RuntimeEndpoint; limit: number; queue: boolean; state: boolean; abort: AbortController }
const METHODS = new Set(['_monkeyai/session/messages', '_monkeyai/session/tool_output', '_monkeyai/session/queue', '_monkeyai/session/state/get'])
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))

export class ClientSessionReads {
  private connection: Connection | null = null
  private remote = false
  attach(agent: ClientContext, endpoint: RuntimeEndpoint | undefined, support: unknown): void {
    this.detach()
    this.remote = endpoint?.target?.transport === 'relay'
    if (!this.remote || !endpoint || !object(support) || support.version !== 1 || !Number.isSafeInteger(support.maxBytes) || Number(support.maxBytes) <= 0 || Number(support.maxBytes) > RUNTIME_READ_MAX_BYTES) return
    this.connection = { agent, endpoint, limit: Number(support.maxBytes), queue: support.queue === true, state: support.state === 1, abort: new AbortController() }
  }
  detach(): void { this.connection?.abort.abort(); this.connection = null }
  stateAvailable(): boolean { return Boolean(this.remote && this.connection?.state) }
  async request<T>(agent: ClientContext, method: string, params: Record<string, unknown>): Promise<T> {
    if (!METHODS.has(method)) throw new Error(ErrorCode.sessionReadsUnavailable)
    if (method === '_monkeyai/session/queue' && params.action !== 'get') throw new Error(ErrorCode.sessionReadsUnavailable)
    if (!this.remote) return agent.request<T>(method, params)
    const connection = this.connection
    if (!connection) throw new Error(ErrorCode.sessionReadsUnavailable)
    if (method === '_monkeyai/session/queue' && !connection.queue) throw new Error(ErrorCode.sessionReadsUnavailable)
    if (method === '_monkeyai/session/state/get' && !connection.state) throw new Error(ErrorCode.sessionReadsUnavailable)
    if (connection.agent !== agent) throw new Error(ErrorCode.deviceTargetChanged)
    const active = () => { if (this.connection !== connection) throw new Error(ErrorCode.deviceTargetChanged) }
    const trace = sessionReadDiagnostics(connection.endpoint, method as SessionReadDiagnostic['method'], params.sessionId)
    // _meta 扩展保持旧 runtime 的参数兼容，不改变请求头和顶层信封。
    const readParams = { ...params, _meta: { ...(object(params._meta) ? params._meta : {}), requestId: trace.requestId } }
    try {
      const result = await readRuntimeResult(connection.endpoint, 'read/session', { method, params: readParams }, { signal: connection.abort.signal, maxBytes: connection.limit, check: active, failed: ErrorCode.sessionReadFailed, tooLarge: ErrorCode.sessionReadTooLarge, progress: trace.progress })
      trace.validate()
      if (method === '_monkeyai/session/messages' && (!object(result) || !object(result.session) || result.session.id !== params.sessionId)) throw new Error(ErrorCode.sessionReadFailed)
      if (method === '_monkeyai/session/tool_output' && (!object(result) || typeof result.output !== 'string' || typeof result.length !== 'number')) throw new Error(ErrorCode.sessionReadFailed)
      if (method === '_monkeyai/session/queue' && (!object(result) || result.sessionId !== params.sessionId || !Number.isSafeInteger(result.eventSeq) || Number(result.eventSeq) < 0 || !object(result.queue) || typeof result.queue.paused !== 'boolean' || !Array.isArray(result.queue.messages))) throw new Error(ErrorCode.sessionReadFailed)
      if (method === '_monkeyai/session/state/get' && (!object(result) || result.sessionId !== params.sessionId || !Number.isSafeInteger(result.eventSeq) || Number(result.eventSeq) < 0 || !object(result.state) || !Array.isArray(result.state.files) || !Array.isArray(result.state.tasks) || !Array.isArray(result.state.plan) || !Array.isArray(result.state.resourceIds) || !object(result.state.resourcePreferences))) throw new Error(ErrorCode.sessionReadFailed)
      active()
      trace.finish('complete')
      return result as T
    } catch (error) { trace.finish('failed', error); throw error }
  }
}
export const clientSessionReads = new ClientSessionReads()
