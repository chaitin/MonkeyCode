/**
 * [INPUT]: 依赖会话读取协商、可信端点、统一 HTTP 请求与结构化诊断。
 * [OUTPUT]: 本机沿用 ACP，远程读取会话正文、设备计划、运行记录与旧提醒摘要；请求标识串联两端日志。
 * [POS]: 大会话正文的传输协调器；断线取消在途读取，按方法校验计划响应，迟到结果不进入新目标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { SessionReadDiagnostic } from '@monkeyai/host-bridge'
import { ErrorCode, type RuntimeEndpoint } from '@monkeyai/protocol'
import { readRuntimeResult, RUNTIME_READ_MAX_BYTES } from '@/services/host/runtime-read'
import { sessionReadDiagnostics } from './session-read-diagnostics'

interface SessionReminder {
  id: string
  sessionId: string
  prompt: string
  rule: string
  next: number
  stopped: boolean
}

interface ReminderList { items: SessionReminder[]; unreadable: number }

interface Connection { reminders: boolean; agent: ClientContext; endpoint: RuntimeEndpoint; limit: number; queue: boolean; state: boolean; abort: AbortController }
const METHODS = new Set(['_monkeyai/session/messages', '_monkeyai/session/tool_output', '_monkeyai/session/queue', '_monkeyai/session/state/get'])
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))

function isSessionReminder(value: unknown): value is SessionReminder {
  return object(value) && typeof value.id === 'string' && typeof value.sessionId === 'string'
    && typeof value.prompt === 'string' && typeof value.rule === 'string'
    && Number.isSafeInteger(value.next) && typeof value.stopped === 'boolean'
}

const timestamp = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 8640000000000000
const optionalStrings = (row: Record<string, unknown>, keys: string[]) => keys.every(k => row[k] === undefined || typeof row[k] === 'string')

function scheduleAttachment(v: unknown) {
  return object(v) && typeof v.name === 'string' && typeof v.uri === 'string'
    && (v.preview === undefined || (object(v.preview) && optionalStrings(v.preview, ['text','image'])))
}

function schedulePlan(v: unknown, zones: Set<string>) {
  if (!object(v) || typeof v.id !== 'string' || !v.id || !Number.isSafeInteger(v.revision) || Number(v.revision) < 1
    || typeof v.enabled !== 'boolean' || typeof v.newChat !== 'boolean' || !timestamp(v.next)
    || !['name','prompt','project','rule','clock','zone','model','effort','notice'].every(k => typeof v[k] === 'string')
    || !optionalStrings(v, ['originSession','runMode','expert','resources','startDate','endDate','endClock','color'])
    || (v.at !== undefined && !timestamp(v.at)) || (v.expiresAt !== undefined && !timestamp(v.expiresAt))
    || (v.files !== undefined && !(Array.isArray(v.files) && v.files.every(f => typeof f === 'string')))
    || (v.attachments !== undefined && !(Array.isArray(v.attachments) && v.attachments.every(scheduleAttachment)))
    || (v.mediaModels !== undefined && !(object(v.mediaModels) && optionalStrings(v.mediaModels, ['image','video'])))) return false
  if (typeof v.zone !== 'string') return false
  if (!zones.has(v.zone)) {
    try { new Intl.DateTimeFormat('en', {timeZone:v.zone}) } catch { return false }
    zones.add(v.zone)
  }
  return true
}

function scheduleRun(v: unknown) {
  return object(v) && ['id','plan','name','status','session','detail'].every(k => typeof v[k] === 'string')
    && typeof v.manual === 'boolean' && timestamp(v.due) && timestamp(v.started) && optionalStrings(v, ['anchor','color'])
    && ['removable','notStarted','sessionStatusUnavailable'].every(k => v[k] === undefined || typeof v[k] === 'boolean')
    && (v.sessionStatus === undefined || (typeof v.sessionStatus === 'string' && ['created','running','idle','interrupted','error'].includes(v.sessionStatus)))
    && (v.missedCount === undefined || (Number.isSafeInteger(v.missedCount) && Number(v.missedCount) >= 0))
}

function scheduleSlot(v: unknown) {
  return object(v) && typeof v.plan === 'string' && timestamp(v.due) && optionalStrings(v, ['runId','runStatus','runDetail'])
    && (v.planOnly === undefined || typeof v.planOnly === 'boolean') && (v.run === undefined || scheduleRun(v.run))
}

// 方法表同时决定远程读取通道与结果校验；新字段由旧客户端忽略。
const scheduleReads = new Map<string, (result: unknown) => boolean>([
  ['list', result => {
    const zones = new Set<string>()
    return Array.isArray(result) && result.every(row => schedulePlan(row, zones))
  }],
  ['runs', result => Array.isArray(result) && result.every(scheduleRun)],
  ['calendar', result => Array.isArray(result) && result.every(scheduleSlot)],
  ['preview', timestamp],
  ['attachmentPreviews', result => object(result) && Object.values(result).every(value => typeof value === 'string')],
])

export class ClientSessionReads {
  private connection: Connection | null = null
  private remote = false
  attach(agent: ClientContext, endpoint: RuntimeEndpoint | undefined, support: unknown, reminders?: unknown): void {
    this.detach()
    this.remote = endpoint?.target?.transport === 'relay'
    if (!this.remote || !endpoint || !object(support) || support.version !== 1 || !Number.isSafeInteger(support.maxBytes) || Number(support.maxBytes) <= 0 || Number(support.maxBytes) > RUNTIME_READ_MAX_BYTES) return
    this.connection = { reminders: object(reminders) && reminders.version === 1, agent, endpoint, limit: Number(support.maxBytes), queue: support.queue === true, state: support.state === 1, abort: new AbortController() }
  }
  detach(): void { this.connection?.abort.abort(); this.connection = null }
  connectedTo(agent: ClientContext): boolean { return this.connection?.agent === agent }
  stateAvailable(): boolean { return Boolean(this.remote && this.connection?.state) }
  remindersAvailable = (): boolean => this.connection?.reminders === true

  async scheduleRequest<T>(agent: ClientContext, name: string, params: Record<string, unknown>): Promise<T> {
    const method = '_monkeyai/schedules/' + name
    if (!this.remote) return agent.request<T>(method, params)
    const conn = this.connection
    if (!conn || conn.agent !== agent) throw new Error(ErrorCode.sessionReadsUnavailable)
    const validate = scheduleReads.get(name)
    if (!validate) return agent.request<T>(method, params)
    const result = await this.readDevice(conn, method, params)
    if (!validate(result)) throw new Error(ErrorCode.sessionReadFailed)
    return result as T
  }

  private async readDevice(conn: Connection, method: string, params: Record<string, unknown>) {
    const check = () => { if (this.connection !== conn) throw new Error(ErrorCode.deviceTargetChanged) }
    const result = await readRuntimeResult(conn.endpoint, 'read/session', { method, params },
      { signal: conn.abort.signal, maxBytes: conn.limit, check, failed: ErrorCode.sessionReadFailed, tooLarge: ErrorCode.sessionReadTooLarge })
    check()
    return result
  }

  async readReminders(agent: ClientContext): Promise<ReminderList> {
    const conn = this.connection
    if (!conn?.reminders || conn.agent !== agent) throw new Error(ErrorCode.sessionReadsUnavailable)
    const result = await this.readDevice(conn, '_monkeyai/session/reminders', {})
    if (!object(result) || !Number.isSafeInteger(result.unreadable) || Number(result.unreadable) < 0
      || !Array.isArray(result.items) || !result.items.every(isSessionReminder)) throw new Error(ErrorCode.sessionReadFailed)
    return { items: result.items, unreadable: Number(result.unreadable) }
  }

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
