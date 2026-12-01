/**
 * [INPUT]: 依赖 ACP SDK、宿主端点、WebSocket 流和操作恢复协调器。
 * [OUTPUT]: 分发目标能力快照、执行设备随包计划样例的文件名与独立交付通知；会话连接、当前界面语言透传、请求预算与远程数据能力；超时经可选宿主记录方法、会话、传输类型与耗时；绑定和清理资源支持与文件引用验证，建连前核验票据与文件域名，握手失败最多再核验一次。 保留 Goal 模式的握手结果。 专家导入收到本次步骤通知后重新计时。知识库原件提交使用独立转换等待预算。
 * [POS]: 消息引用仅在当前连接声明版本 1 时启用，多段另需 multiple=true；当前设备工作台到固定执行目标的 ACP 接缝；显示容器变化不改变连接。
 * 远程计划管理和恢复提醒按目标端点分别协商。当前连接和通知监听都就绪后才领取恢复提醒。附件复制需执行端声明能力。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import * as acp from '@agentclientprotocol/sdk'
import i18next from 'i18next'
import type { CapabilitiesSnapshot, CapabilityStatus, ExpertImportProgress, SessionMessageNotification, SessionStateNotification, SessionResourceState, SessionToolProgressNotification, SessionToolSummaryNotification, SkillPackagesChanged } from '@monkeyai/protocol'
import { host } from '@/services/host'
import { openWebSocket, webSocketStream } from './websocket-stream'
import { attachOperations, clientOperations } from './operations'
import { clientUploads } from './uploads'
import { clientFiles } from './files'
import { clientFileReferences } from './file-references'
import { clientDirectories } from './directories'
import { clientSessionReads } from './session-reads'
import { clientConfigReads } from './config-reads'
import { clientInteractionReads } from './interaction-reads'
import { clientResourceWrites } from './resource-writes'
import { clientCapabilityWrites } from './capability-writes'
import { CAPABILITY_INVOKE_METHOD } from '@monkeyai/protocol'
import { clientResourceSupport } from './resource-support'
import { clientTerminals } from '../terminal/index.ts'
import { assertRemoteAcpRequestSize, isResourceWriteMethod } from '@monkeyai/protocol'
import { parseInteractionReference, type InteractionReference } from '@monkeyai/protocol'
import type { SessionHistoryChangedNotification } from '@monkeyai/protocol'

// 前端的 ACP client：用 WebSocket 直连运行时的本机 HTTP 面，地址和 token 由宿主给。
// 会话数据的消费者（store）通过 setHandlers 注册回调，避免 service 反向依赖 store。

export { clientSessionReads }
export type SessionUpdateHandler = (n: acp.SessionNotification) => void
export type PermissionHandler = (req: acp.RequestPermissionRequest) => Promise<acp.RequestPermissionResponse>
let browserAnnotationsSupported = false
export const supportsBrowserAnnotations = () => browserAnnotationsSupported && Boolean(connection && !connection.signal.aborted)
let goalModeSupported = false
let schedulesSupported = false
let calendarSupported = false
let planFieldsSupported = false
let intervalPlansSupported = false
let timeRangesSupported = false
let planMediaModelsSupported = false
export const supportsPlanMediaModels = () => supportsSchedules() && planMediaModelsSupported
export const supportsPlanTimeRanges = () => supportsPlanFields() && timeRangesSupported
export const supportsIntervalPlans = () => supportsPlanFields() && intervalPlansSupported
let customPlanColorsSupported = false
let planAttachmentsSupported = false
let planAttachmentCopySupported = false
export const supportsPlanAttachmentCopy = () => supportsPlanAttachments() && planAttachmentCopySupported
let onboardingSamplesSupported = false
export let onboardingSampleFiles: Readonly<Record<string, string>> | undefined
export const supportsOnboardingSamples = () => supportsPlanAttachments() && onboardingSamplesSupported
export const supportsPlanAttachments = () => supportsSchedules() && planAttachmentsSupported
export const supportsCustomPlanColors = () => supportsPlanFields() && customPlanColorsSupported
export const supportsPlanFields = () => supportsSchedules() && planFieldsSupported
export const supportsScheduleCalendar = () => supportsSchedules() && calendarSupported
export const supportsSchedules = () => schedulesSupported && Boolean(connection && !connection.signal.aborted)
export type ScheduleNotice = {id:string; plan?:string; name:string; status:string; detail?:string; session?:string; body?:string}
const scheduleListeners = new Set<(notice:ScheduleNotice)=>void>()
let checkRecoveredNotices: (() => void) | undefined
const changedListeners = new Set<(sessionListChanged: boolean, fromWriter: boolean)=>void>()
export function onSchedulesChanged(listener:(sessionListChanged: boolean, fromWriter: boolean)=>void){changedListeners.add(listener);return ()=>{changedListeners.delete(listener)}}
type ScheduleSessionReady = {id:string; plan:string; session:string}
const readyListeners = new Set<(notice:ScheduleSessionReady)=>void>()
export function onScheduleSessionReady(listener:(notice:ScheduleSessionReady)=>void) {
  readyListeners.add(listener)
  return () => { readyListeners.delete(listener) }
}
export function onScheduleFinished(listener:(notice:ScheduleNotice)=>void) {
  scheduleListeners.add(listener)
  checkRecoveredNotices?.()
  return () => { scheduleListeners.delete(listener) }
}

function recoveredNoticeReader(agent: acp.ClientContext, signal: AbortSignal, current: () => boolean) {
  const listening = () => current() && !signal.aborted && scheduleListeners.size > 0
  const buffered: ScheduleNotice[] = []
  let busy = false, again = false, delay = 1000
  let retry: ReturnType<typeof setTimeout> | undefined
  signal.addEventListener('abort', () => clearTimeout(retry), {once:true})
  function publish() {
    while (buffered.length && listening()) {
      const notice = buffered.shift()!
      for (const listener of scheduleListeners) listener(notice)
    }
  }
  async function check() {
    if (!listening()) return
    if (busy) { again = true; return }
    busy = true
    clearTimeout(retry)
    try {
      publish() // 请求发出后监听可能已卸载；只向同一连接的下一次订阅补发。
      do {
        if (!listening()) break
        again = false
        const batch = await agent.request<{items: ScheduleNotice[]; more: boolean}>('_monkeyai/schedules/takeRecoveredNotices', {})
        if (!current() || signal.aborted) return
        delay = 1000
        buffered.push(...batch.items)
        publish()
        again ||= batch.more
      } while (again)
    } catch {
      // 握手可能早于设备登录就绪，不让暂时的拒绝一直等到下一次计划变更。
      if (listening()) {
        retry = setTimeout(() => { void check() }, delay)
        delay = Math.min(60000, delay * 2)
      }
    } finally { busy = false }
  }
  return () => { void check() }
}
export const supportsGoalMode = () => goalModeSupported
let messageQuotesSupported = false
let multipleMessageQuotesSupported = false
let fileSelectionsSupported = false
export const supportsFileSelections = () => fileSelectionsSupported && Boolean(connection && !connection.signal.aborted)
let quoteFilesSupported = false
export const supportsMessageQuotes = (count = 1, files = false) => messageQuotesSupported && (!files || quoteFilesSupported) && (count <= 1 || multipleMessageQuotesSupported) && Boolean(connection && !connection.signal.aborted)
const connectionListeners = new Set<(connected: boolean) => void>()
/** 到运行时的连接建立（true）或断开（false）；能力的 MCP 客户端跟着它重连 */
export function onConnection(listener: (connected: boolean) => void): () => void { connectionListeners.add(listener); return () => { connectionListeners.delete(listener) } }
const announce = (connected: boolean) => { for (const listener of connectionListeners) listener(connected) }

// 运行时的扩展方法：引擎向用户提问（AskUserQuestion），以及审批/提问作废通知
export interface QuestionOption {
  label: string
  description?: string
}
export interface Question {
  question: string
  header: string
  options: QuestionOption[]
  multiSelect: boolean
}
export interface Answer {
  header: string
  question: string
  selected: string[]
  custom?: boolean
}
export interface QuestionRequest {
  sessionId: string
  requestId: string
  questions: Question[]
  _meta?: { requestId?: string; interactionVersion?: string; answerMethod?: string }
}
export interface QuestionResponse {
  answers?: Answer[]
  cancelled?: boolean
  invalidated?: boolean
  _meta?: { abandoned?: boolean }
}
export interface RequestCancelled {
  sessionId: string
  requestId: string
  /** 审批附带对应的工具调用 ID，客户端按它匹配卡片 */
  toolCallId?: string
  interactionVersion?: string
  reason: string
}
export type QuestionHandler = (req: QuestionRequest) => Promise<QuestionResponse>
export type RequestCancelledHandler = (info: RequestCancelled) => void

let handlers: {
  onUpdate: SessionUpdateHandler
  onDelivery?: (notification: import('@monkeyai/protocol').SessionDeliveryNotification) => void
  onMessage?: (message: SessionMessageNotification) => void
  onHistoryChanged?: (change: SessionHistoryChangedNotification) => void
  onSessionState: (state: SessionStateNotification) => void
  /** 会话已从本机删除，本客户端或其它客户端删的都会收到 */
  onSessionDeleted?: (sessionId: string) => void
  onResourcesChanged?: (state: SessionResourceState) => void
  onSkillPackagesChanged?: (state: SkillPackagesChanged) => void
  onPermission: PermissionHandler
  onQuestion: QuestionHandler
  onInteractionRequest?: (reference: InteractionReference) => Promise<unknown>
  onRequestCancelled: RequestCancelledHandler
  /** 本轮工具执行的进度快照：原地替换当前进度条，轮次结束由状态通知清除 */
  onToolProgress?: (progress: SessionToolProgressNotification) => void
  /** 一批工具完成后的展示小结，补挂到已收到的工具卡上 */
  onToolSummary?: (summary: SessionToolSummaryNotification) => void
  /** 通道意外关闭（运行时退出/重启）；主动 disconnect 不触发 */
  onDisconnect: () => void
  /** 运行时的本地/团队配置变了（同步完成、密钥轮换），UI 该重新拉配置 */
  onConfigChanged: () => void
} = {
  onUpdate: () => {},
  onSessionState: () => {},
  onPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
  onQuestion: async () => ({ cancelled: true }),
  onRequestCancelled: () => {},
  onDisconnect: () => {},
  onConfigChanged: () => {},
}
export function setHandlers(h: typeof handlers): void {
  handlers = h
}

/** 请求超时：message 固定为 acp_timeout，调用方据此复位状态并给重试入口 */
export class AcpTimeoutError extends Error {
  readonly method: string
  readonly timeoutMs: number
  constructor(method: string, timeoutMs: number) {
    super(ErrorCode.acpTimeout)
    this.name = 'AcpTimeoutError'
    this.method = method
    this.timeoutMs = timeoutMs
  }
}

export const REQUEST_TIMEOUT_MS = 30_000
export const LONG_REQUEST_TIMEOUT_MS = 180_000
export const EXPERT_IMPORT_TIMEOUT_MS = 600_000

/** 每个方法的等待上限；null 表示不限时 */
export function requestTimeout(method: string): number | null {
  // 一轮对话的时长由模型和工具决定，结束靠 session/cancel，不能限时
  if (method === acp.methods.agent.session.prompt) return null
  // 专家包逐个上传完整技能，等待上限独立于单资源写入；超时后不能自动重放。
  if (method === '_monkeyai/resources/experts/import') return EXPERT_IMPORT_TIMEOUT_MS
  // 原件提交可能等待服务端向转换器发送整个文件，额外一分钟用于传输回执。
  if (method === '_monkeyai/kb/imports/upload') return 16 * 60_000
  // 会拉起引擎会话、下载或准备资源、连接 MCP 的调用：引擎冷启动和技能包下载都可能超过 30 秒
  if (
    method === acp.methods.agent.session.new ||
    method === acp.methods.agent.session.load ||
    method === '_monkeyai/runtime/restart' ||
    method === '_monkeyai/session/model/set' ||
    // 压缩上下文要跑一次完整的摘要模型调用
    method === '_monkeyai/session/compact' ||
    // 批量删除逐个等引擎收尾
    method === '_monkeyai/sessions/delete' ||
    // 反馈最多带 15 MiB 截图，慢网络下上传超过 30 秒
    method === '_monkeyai/feedback/submit' ||
    method === '_monkeyai/kb/documents/original' ||
    method === '_monkeyai/kb/assets/get' ||
    method.startsWith('_monkeyai/resources/') ||
    method.startsWith('_monkeyai/session/resources')
  )
    return LONG_REQUEST_TIMEOUT_MS
  return REQUEST_TIMEOUT_MS
}

type RequestOptions = Parameters<acp.ClientContext['request']>[2]

/** 界面展示语言随请求发送，不改写持久恢复中的业务负载。 */
export function withClientLanguage(method: string, params: unknown, language: string): unknown {
  if (!language || !(method.startsWith('session/') || method.startsWith('_monkeyai/session/'))) return params
  if (!params || typeof params !== 'object' || Array.isArray(params)) return params
  const input = params as Record<string, unknown>
  if (input._meta !== undefined && (!input._meta || typeof input._meta !== 'object' || Array.isArray(input._meta))) return params
  return { ...input, _meta: { ...input._meta as Record<string, unknown>, clientLanguage: language } }
}

// 运行时活着但卡住时连接不会关闭，请求会永远挂起。这里给每个请求加上限时：
// 超时只在本端拒绝，不触发断线重连（运行时可能只是忙），由调用方复位 loading 状态并提供重试。
function withTimeouts(agent: acp.ClientContext, remote = false): acp.ClientContext {
  const request = (method: string, params?: unknown, options?: RequestOptions): Promise<unknown> => {
    params = withClientLanguage(method, params, i18next.language)
    if (remote) {
      try { assertRemoteAcpRequestSize(method, params) } catch (error) { return Promise.reject(error) }
    }
    const limit = requestTimeout(method)
    const started = performance.now()
    const pending = agent.request(method, params, options)
    if (limit === null) return pending
    const sessionId = (params as { sessionId?: unknown } | undefined)?.sessionId
    return new Promise((resolve, reject) => {
      let unwatch: (() => void) | undefined
      const expire = () => {
        unwatch?.()
        reject(new AcpTimeoutError(method, limit))
        try {
          void host.reportAcpTimeout?.({
            method,
            ...(typeof sessionId === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(sessionId) ? { sessionId } : {}),
            transport: remote ? 'relay' : 'local',
            timeoutMs: limit,
            elapsedMs: Math.max(0, Math.round(performance.now() - started)),
          }).catch(() => {})
        } catch { /* 旧宿主或日志故障不影响原有超时结果。 */ }
      }
      let timer = setTimeout(expire, limit)
      const progressId = (params as { progressId?: unknown } | undefined)?.progressId
      if (method === '_monkeyai/resources/experts/import' && typeof progressId === 'string') {
        unwatch = clientResourceSupport.watchImport(progressId, () => {
          clearTimeout(timer)
          timer = setTimeout(expire, limit)
        })
      }
      pending.then(
        (value) => {
          clearTimeout(timer)
          unwatch?.()
          resolve(value)
        },
        (error) => {
          clearTimeout(timer)
          unwatch?.()
          reject(error)
        },
      )
    })
  }
  return new Proxy(agent, {
    get(target, property, receiver) {
      if (property === 'request') return request
      if (property === 'notify' && remote) return async (method: string, params?: unknown) => {
        assertRemoteAcpRequestSize(method, params)
        await agent.notify(method, params)
      }
      const value = Reflect.get(target, property, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

let connection: acp.ClientConnection | null = null
let agentContext: acp.ClientContext | null = null
let connecting: Promise<acp.ClientContext> | null = null
let pendingAbort: AbortController | null = null
let generation = 0

/**
 * 打开到运行时的 WebSocket，返回把它包成 ACP 流的函数：流要到确认没被取消、马上交给连接时才建。
 * opened.close 释放已经打开、但还没交给连接的 socket。
 */
async function openChannel(signal: AbortSignal, opened: { close?: () => void; endpoint?: RuntimeEndpoint }): Promise<() => acp.Stream> {
  let endpoint = await host.getRuntimeEndpoint()
  signal.throwIfAborted()
  // 先取得当前票据，再沿原逻辑连接核验。有效票据也可能绑定升级前的文件域名。
  // 两步之间若宿主已完成更新，可复用它的新结果；不能让旧连接的 token 跳过更新后的缓存。
  if (endpoint?.target?.transport === 'relay') {
    endpoint = await host.getRuntimeEndpoint(endpoint.token)
    signal.throwIfAborted()
  }
  // 运行时刚崩溃时宿主可能还给出旧地址：连不上就再问一次，地址变了再试，没变就算这次失败，由调用方按自己的节奏重连
  let tried: RuntimeEndpoint | null = null
  let refreshed = false
  while (endpoint && (endpoint.httpBase !== tried?.httpBase || endpoint.token !== tried.token)) {
    try {
      const socket = await openWebSocket(runtimeAcpTarget(endpoint), signal)
      opened.close = () => socket.close()
      opened.endpoint = endpoint
      return () => webSocketStream(socket)
    } catch (error) {
      signal.throwIfAborted()
      console.warn('[acp] runtime websocket unavailable', error)
      tried = endpoint
      if (endpoint.target?.transport === 'relay') {
        if (refreshed) break
        refreshed = true
        endpoint = await host.getRuntimeEndpoint(endpoint.token)
      } else endpoint = await host.getRuntimeEndpoint()
      signal.throwIfAborted()
    }
  }
  // 没有宿主（浏览器版）或地址一直连不上
  throw new Error(ErrorCode.runtimeUnavailable)
}

/** 建立（或复用）到运行时的连接，返回可发请求的 agent 上下文 */
export function connect(): Promise<acp.ClientContext> {
  if (connection && agentContext && !connection.signal.aborted) return Promise.resolve(agentContext)
  if (connection?.signal.aborted) disconnect()
  if (connecting) return connecting
  const current = generation
  const abort = new AbortController()
  pendingAbort = abort
  const active = () => current === generation && !abort.signal.aborted
  let pendingConnection: acp.ClientConnection | null = null
  const opened: { close?: () => void; endpoint?: RuntimeEndpoint } = {}
  abort.signal.addEventListener('abort', () => pendingConnection?.close(), { once: true })
  const task = (async () => {
    try {
      const channel = await openChannel(abort.signal, opened)
      abort.signal.throwIfAborted()
      const conn = acp
        .client({ name: 'monkeyai-web' })
        .onRequest(acp.methods.client.session.requestPermission, ({ params }) => (active() ? handlers.onPermission(params) : { outcome: { outcome: 'cancelled' as const }, _meta: { abandoned: true } }))
        .onRequest('_monkeyai/session/interaction/request', parseInteractionReference,
          ({ params }) => active() && handlers.onInteractionRequest ? handlers.onInteractionRequest(params) : { _meta: { abandoned: true } })
        .onNotification(acp.methods.client.session.update, ({ params }) => {
          if (active()) handlers.onUpdate(params)
        })
        .onNotification('_monkeyai/capabilities/changed', p => p as CapabilitiesSnapshot,
          ({ params }) => { if (active()) clientCapabilityWrites.update(params) })
        .onNotification('_monkeyai/schedules/changed', p=>p as {sessionListChanged?: boolean; fromWriter?: boolean}, ({params})=>{if(active() && supportsSchedules()){checkRecoveredNotices?.();for(const listener of changedListeners)listener(params?.sessionListChanged === true, params?.fromWriter === true)}})
        .onNotification('_monkeyai/schedules/sessionReady', p=>p as ScheduleSessionReady, ({params})=>{if(active() && supportsSchedules())for(const listener of readyListeners)listener(params)})
        .onNotification('_monkeyai/schedules/finished', p=>p as ScheduleNotice, ({params})=>{if(active() && supportsSchedules())for(const listener of scheduleListeners)listener(params)})
        .onNotification('_monkeyai/session/delivery', p => p as import('@monkeyai/protocol').SessionDeliveryNotification,
          ({ params }) => { if (active()) handlers.onDelivery?.(params) })
        .onNotification(
          '_monkeyai/session/message',
          (p) => p as SessionMessageNotification,
          ({ params }) => { if (active()) handlers.onMessage?.(params) },
        )
        .onNotification(
          '_monkeyai/session/state',
          (p) => p as SessionStateNotification,
          ({ params }) => {
            if (active()) handlers.onSessionState(params)
          },
        )
        .onNotification('_monkeyai/session/history_changed', p => p as SessionHistoryChangedNotification,
          ({ params }) => { if (active()) handlers.onHistoryChanged?.(params) })
        .onRequest(
          '_monkeyai/session/question',
          (p) => p as QuestionRequest,
          ({ params }) => (active() ? handlers.onQuestion(params) : { cancelled: true, _meta: { abandoned: true } }),
        )
        .onNotification(
          '_monkeyai/session/request_cancelled',
          (p) => p as RequestCancelled,
          ({ params }) => {
            if (active()) handlers.onRequestCancelled(params)
          },
        )
        .onNotification(
          '_monkeyai/session/tool_progress',
          (p) => p as SessionToolProgressNotification,
          ({ params }) => { if (active()) handlers.onToolProgress?.(params) },
        )
        .onNotification(
          '_monkeyai/session/tool_summary',
          (p) => p as SessionToolSummaryNotification,
          ({ params }) => { if (active()) handlers.onToolSummary?.(params) },
        )
        .onNotification(
          '_monkeyai/session/deleted',
          (p) => p as { sessionId: string },
          ({ params }) => { if (active()) handlers.onSessionDeleted?.(params.sessionId) },
        )
        .onNotification(
          '_monkeyai/session/resources/changed',
          (p) => p as SessionResourceState,
          ({ params }) => { if (active()) handlers.onResourcesChanged?.(params) },
        )
        .onNotification(
          '_monkeyai/config/changed',
          (p) => p as Record<string, never>,
          () => {
            if (active()) handlers.onConfigChanged()
          },
        )
        .onNotification('_monkeyai/resources/experts/import_progress', p => p as { progressId: string; progress: ExpertImportProgress },
          ({ params }) => { if (active()) clientResourceSupport.importProgress(params.progressId, params.progress) })
        .onNotification('_monkeyai/resources/skills/packages/changed', p => p as SkillPackagesChanged,
          ({ params }) => { if (active()) handlers.onSkillPackagesChanged?.(params) })
        .connect(channel())
      pendingConnection = conn
      const initialized = await conn.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { _meta: { messageSnapshots: true, interactionReplies: true, ...(opened.endpoint?.target?.transport === 'relay' ? { historyHTTP: true, queueHTTP: true, historyRefresh: true, configHTTP: true, stateHTTP: true, interactionHTTP: true } : {}) } },
        clientInfo: { name: 'monkeyai-web', version: '0.1.0' },
      })
      abort.signal.throwIfAborted()
      void conn.closed.then(() => {
        if (connection !== conn) return
        disconnect()
        handlers.onDisconnect()
      })
      connection = conn
      const remote = opened.endpoint?.target?.transport === 'relay'
      const plans = initialized.agentCapabilities?._meta?.schedules as Record<string, unknown> | undefined
      planAttachmentsSupported = plans?.attachments === true
      planAttachmentCopySupported = plans?.copyAttachments === true
      onboardingSamplesSupported = plans?.onboardingSamples === true
      const sampleFiles = plans?.onboardingSampleFiles
      onboardingSampleFiles = sampleFiles && typeof sampleFiles === 'object' && !Array.isArray(sampleFiles)
        ? Object.fromEntries(Object.entries(sampleFiles).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
        : undefined
      calendarSupported = plans?.calendar === true
      planFieldsSupported = plans?.planFields === true
      intervalPlansSupported = plans?.intervals === true
      timeRangesSupported = plans?.timeRanges === true
      planMediaModelsSupported = plans?.mediaModels === true
      customPlanColorsSupported = plans?.customColors === true
      const connectedAgent = withTimeouts(conn.agent, opened.endpoint?.target?.transport === 'relay')
      const quoteSupport = initialized.agentCapabilities?._meta?.messageQuotes as { version?: number; multiple?: boolean; attachments?: boolean; fileVersions?: number } | undefined
      browserAnnotationsSupported = (initialized.agentCapabilities?._meta?.browserAnnotations as { version?: number } | undefined)?.version === 1
      fileSelectionsSupported = initialized.agentCapabilities?._meta?.fileSelections === 1
      messageQuotesSupported = quoteSupport?.version === 1
      multipleMessageQuotesSupported = quoteSupport?.multiple === true
      quoteFilesSupported = quoteSupport?.attachments === true && quoteSupport.fileVersions === 1
      goalModeSupported = (initialized.agentCapabilities?._meta?.goalMode as { version?: number } | undefined)?.version === 1
      agentContext = connectedAgent
      attachOperations(connectedAgent, opened.endpoint?.target, initialized.agentCapabilities?._meta?.operations,
        (method, params) => method === CAPABILITY_INVOKE_METHOD ? clientCapabilityWrites.submit(connectedAgent, method, params) : isResourceWriteMethod(method) ? clientResourceWrites.submit(connectedAgent, method, params) : connectedAgent.request(method, params))
      clientUploads.attach(agentContext, opened.endpoint?.target, initialized.agentCapabilities?._meta?.uploads)
      clientFiles.attach(agentContext, opened.endpoint, initialized.agentCapabilities?._meta?.fileLinks)
      clientFileReferences.attach(agentContext, opened.endpoint)
      clientDirectories.attach(agentContext, opened.endpoint, initialized.agentCapabilities?._meta?.directories)
      clientSessionReads.attach(agentContext, opened.endpoint, initialized.agentCapabilities?._meta?.sessionReads, initialized.agentCapabilities?._meta?.sessionReminders)
      clientConfigReads.attach(agentContext, opened.endpoint, initialized.agentCapabilities?._meta?.configReads)
      clientInteractionReads.attach(opened.endpoint, initialized.agentCapabilities?._meta?.interactionReads)
      clientCapabilityWrites.attach(agentContext, opened.endpoint, initialized.agentCapabilities?._meta?.capabilityWrites, initialized.agentCapabilities?._meta?.operations,
        (initialized.agentCapabilities?._meta?.capabilities as Record<string, CapabilityStatus> | undefined)?.design)
      if (opened.endpoint?.target?.transport === 'relay') void clientCapabilityWrites.refresh()
      clientResourceWrites.attach(agentContext, opened.endpoint, initialized.agentCapabilities?._meta?.resourceWrites)
      clientResourceSupport.attach(agentContext, initialized.agentCapabilities?._meta?.resourceSupport)
      clientTerminals.attach(agentContext, opened.endpoint, initialized.agentCapabilities?._meta?.terminal)
      schedulesSupported = plans?.version === 1 && (!remote || (plans.httpReads === true && clientSessionReads.connectedTo(agentContext)))
      checkRecoveredNotices = schedulesSupported && plans?.recoveredNotices === true
        ? recoveredNoticeReader(connectedAgent, conn.signal, active) : undefined
      checkRecoveredNotices?.()
      announce(true)
      return agentContext
    } catch (error) {
      abort.abort(error)
      opened.close?.()
      throw error
    }
  })()
  connecting = task
  const finish = () => {
    if (connecting === task) connecting = null
    if (pendingAbort === abort) pendingAbort = null
  }
  void task.then(finish, finish)
  return task
}

/** 账号切换后运行时会重启，旧通道作废 */
export function disconnect(): void {
  checkRecoveredNotices = undefined
  onboardingSampleFiles = undefined
  schedulesSupported = false
  browserAnnotationsSupported = false
  messageQuotesSupported = false
  multipleMessageQuotesSupported = false
  quoteFilesSupported = false
  fileSelectionsSupported = false
  clientTerminals.detach()
  generation++
  clientOperations.detach()
  clientUploads.detach()
  clientFiles.detach()
  clientFileReferences.detach()
  clientDirectories.detach()
  clientSessionReads.detach()
  clientConfigReads.detach()
  clientInteractionReads.detach()
  clientResourceWrites.detach()
  clientCapabilityWrites.detach()
  clientResourceSupport.detach()
  pendingAbort?.abort(new Error('ACP connection cancelled'))
  pendingAbort = null
  connecting = null
  const conn = connection
  connection = null
  agentContext = null
  conn?.close()
  if (conn) announce(false)
}

export const methods = acp.methods
export type { ClientContext } from '@agentclientprotocol/sdk'
import { ErrorCode, runtimeAcpTarget, type RuntimeEndpoint } from '@monkeyai/protocol'
