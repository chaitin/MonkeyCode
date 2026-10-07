import * as acp from '@agentclientprotocol/sdk'
import type { CanvasChangedNotification, CanvasJuryResult, CanvasMediaProgressNotification, CanvasPreviewRequestNotification, SessionMessageNotification, SessionStateNotification, SessionResourceState, SessionToolProgressNotification, SessionToolSummaryNotification, SkillPackagesChanged } from '@monkeyai/protocol'
import type { BrowserSessionState } from '@monkeyai/protocol/browser'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { ACP_CLOSED_MESSAGE, ACP_PORT_MESSAGE } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { portStream } from './port-stream'
import { openWebSocket, webSocketStream } from './websocket-stream'

// 前端的 ACP client。优先用 WebSocket 直连运行时的本机 HTTP 面（地址和 token 由宿主给）；
// 宿主给不出地址（浏览器版、运行时的 HTTP 面没起来）或握手失败时，退回宿主转交的 MessagePort。
// 会话数据的消费者（store）通过 setHandlers 注册回调，避免 service 反向依赖 store。

export type SessionUpdateHandler = (n: acp.SessionNotification) => void
export type PermissionHandler = (req: acp.RequestPermissionRequest) => Promise<acp.RequestPermissionResponse>
const browserListeners = new Set<(state: BrowserSessionState) => void>()
export function onBrowserState(listener: (state: BrowserSessionState) => void): () => void { browserListeners.add(listener); return () => { browserListeners.delete(listener) } }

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
}
export interface QuestionResponse {
  answers?: Answer[]
  cancelled?: boolean
}
export interface RequestCancelled {
  sessionId: string
  requestId: string
  /** 审批附带对应的工具调用 ID，客户端按它匹配卡片 */
  toolCallId?: string
  reason: string
}
export type QuestionHandler = (req: QuestionRequest) => Promise<QuestionResponse>
export type RequestCancelledHandler = (info: RequestCancelled) => void

let handlers: {
  onUpdate: SessionUpdateHandler
  onMessage?: (message: SessionMessageNotification) => void
  onSessionState: (state: SessionStateNotification) => void
  /** 会话已从本机删除，本客户端或其它客户端删的都会收到 */
  onSessionDeleted?: (sessionId: string) => void
  onResourcesChanged?: (state: SessionResourceState) => void
  onSkillPackagesChanged?: (state: SkillPackagesChanged) => void
  onCanvasChanged?: (state: CanvasChangedNotification) => void
  onCanvasMediaProgress?: (state: CanvasMediaProgressNotification) => void
  onCanvasPreviewRequested?: (state: CanvasPreviewRequestNotification) => void
  onCanvasJuryChanged?: (state: CanvasJuryResult) => void
  onPermission: PermissionHandler
  onQuestion: QuestionHandler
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

/** 每个方法的等待上限；null 表示不限时 */
export function requestTimeout(method: string): number | null {
  // 一轮对话的时长由模型和工具决定，结束靠 session/cancel，不能限时
  if (method === acp.methods.agent.session.prompt) return null
  // 分层包含多次模型生成，由媒体提供方控制超时；本端提前超时不会取消后台任务。
  if (method === '_monkeyai/design/canvas/media') return null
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
    method.startsWith('_monkeyai/resources/') ||
    method.startsWith('_monkeyai/session/resources')
  )
    return LONG_REQUEST_TIMEOUT_MS
  return REQUEST_TIMEOUT_MS
}

type RequestOptions = Parameters<acp.ClientContext['request']>[2]

// 运行时活着但卡住时 MessagePort 不会关闭，请求会永远挂起。这里给每个请求加上限时：
// 超时只在本端拒绝，不触发断线重连（运行时可能只是忙），由调用方复位 loading 状态并提供重试。
function withTimeouts(agent: acp.ClientContext): acp.ClientContext {
  const request = (method: string, params?: unknown, options?: RequestOptions): Promise<unknown> => {
    const limit = requestTimeout(method)
    const pending = agent.request(method, params, options)
    if (limit === null) return pending
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new AcpTimeoutError(method, limit)), limit)
      pending.then(
        (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        (error) => {
          clearTimeout(timer)
          reject(error)
        },
      )
    })
  }
  return new Proxy(agent, {
    get(target, property, receiver) {
      if (property === 'request') return request
      const value = Reflect.get(target, property, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

let connection: acp.ClientConnection | null = null
let agentContext: acp.ClientContext | null = null
let connecting: Promise<acp.ClientContext> | null = null
let pendingAbort: AbortController | null = null
let awaitedPortRequest: string | null = null
let generation = 0
/** 当前连接或正在建立的连接已经拿到了 MessagePort；只有这种通道需要宿主转告运行时退出 */
let viaPort = false

function waitForPort(requestId: string, signal: AbortSignal): Promise<MessagePort> {
  awaitedPortRequest = requestId
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      window.removeEventListener('message', onMessage)
      signal.removeEventListener('abort', onAbort)
      if (awaitedPortRequest === requestId) awaitedPortRequest = null
    }
    const onAbort = () => {
      cleanup()
      reject(signal.reason)
    }
    const onMessage = (e: MessageEvent) => {
      if (e.source !== window || e.data?.type !== ACP_PORT_MESSAGE || !e.ports[0]) return
      if (e.data.requestId !== requestId) return
      cleanup()
      resolve(e.ports[0])
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('acp port timeout'))
    }, 25_000)
    window.addEventListener('message', onMessage)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
  })
}

/**
 * 打开到运行时的通道，返回把它包成 ACP 流的函数：流要到确认没被取消、马上交给连接时才建。
 * opened.close 释放已经拿到、但还没交给连接的通道。
 */
async function openChannel(signal: AbortSignal, opened: { close?: () => void }): Promise<() => acp.Stream> {
  let endpoint = await host.getRuntimeEndpoint()
  signal.throwIfAborted()
  // 运行时刚崩溃时宿主可能还给出旧地址：连不上就再问一次，地址变了再试，没变才退回 MessagePort
  let tried: RuntimeEndpoint | null = null
  while (endpoint && (endpoint.httpBase !== tried?.httpBase || endpoint.token !== tried.token)) {
    try {
      const socket = await openWebSocket(runtimeAcpTarget(endpoint), signal)
      opened.close = () => socket.close()
      return () => webSocketStream(socket)
    } catch (error) {
      signal.throwIfAborted()
      console.warn('[acp] runtime websocket unavailable', error)
      tried = endpoint
      endpoint = await host.getRuntimeEndpoint()
      signal.throwIfAborted()
    }
  }
  const requestId = crypto.randomUUID()
  const portPromise = waitForPort(requestId, signal).then((port) => {
    // 拿到端口才算走 MessagePort：等端口期间到达的退出通知属于已经不在的旧运行时，宿主这次请求会自己失败或给出新端口
    viaPort = true
    opened.close = () => port.close()
    return port
  })
  // 同时观察两条失败路径，避免宿主失败后留下未处理的端口超时。
  const [, port] = await Promise.all([Promise.resolve().then(() => host.connectAcp(requestId)), portPromise])
  return () => portStream(port)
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
  const opened: { close?: () => void } = {}
  abort.signal.addEventListener('abort', () => pendingConnection?.close(), { once: true })
  viaPort = false
  const task = (async () => {
    try {
      const channel = await openChannel(abort.signal, opened)
      abort.signal.throwIfAborted()
      const conn = acp
        .client({ name: 'monkeyai-web' })
        .onRequest(acp.methods.client.session.requestPermission, ({ params }) => (active() ? handlers.onPermission(params) : { outcome: { outcome: 'cancelled' as const } }))
        .onNotification(acp.methods.client.session.update, ({ params }) => {
          if (active()) handlers.onUpdate(params)
        })
        .onNotification('_monkeyai/session/browser/changed', p => p as BrowserSessionState, ({ params }) => { if (active()) for (const listener of browserListeners) listener(params) })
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
        .onRequest(
          '_monkeyai/session/question',
          (p) => p as QuestionRequest,
          ({ params }) => (active() ? handlers.onQuestion(params) : { cancelled: true }),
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
          M.designCanvasChanged.name,
          (p) => p as CanvasChangedNotification,
          ({ params }) => { if (active()) handlers.onCanvasChanged?.(params) },
        )
        .onNotification(
          M.designCanvasMediaProgress.name,
          (p) => p as CanvasMediaProgressNotification,
          ({ params }) => { if (active()) handlers.onCanvasMediaProgress?.(params) },
        )
        .onNotification(
          M.designCanvasPreviewRequested.name,
          (p) => p as CanvasPreviewRequestNotification,
          ({ params }) => { if (active()) handlers.onCanvasPreviewRequested?.(params) },
        )
        .onNotification(
          M.designCanvasJuryChanged.name,
          (p) => p as CanvasJuryResult,
          ({ params }) => { if (active()) handlers.onCanvasJuryChanged?.(params) },
        )
        .onNotification(
          '_monkeyai/config/changed',
          (p) => p as Record<string, never>,
          () => {
            if (active()) handlers.onConfigChanged()
          },
        )
        .onNotification('_monkeyai/resources/skills/packages/changed', p => p as SkillPackagesChanged,
          ({ params }) => { if (active()) handlers.onSkillPackagesChanged?.(params) })
        .connect(channel())
      pendingConnection = conn
      await conn.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { _meta: { messageSnapshots: true } },
        clientInfo: { name: 'monkeyai-web', version: '0.1.0' },
      })
      abort.signal.throwIfAborted()
      void conn.closed.then(() => {
        if (connection !== conn) return
        disconnect()
        handlers.onDisconnect()
      })
      connection = conn
      agentContext = withTimeouts(conn.agent)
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
  generation++
  pendingAbort?.abort(new Error('ACP connection cancelled'))
  pendingAbort = null
  connecting = null
  viaPort = false
  const conn = connection
  connection = null
  agentContext = null
  conn?.close()
}

// 宿主说运行时没了：对端进程死掉时 MessagePort 不会触发关闭，只能靠这条通知。WebSocket 自己会报告断开，不受它影响
window.addEventListener('message', (e: MessageEvent) => {
  if (e.source !== window) return
  if (e.data?.type === ACP_PORT_MESSAGE && e.data.requestId !== awaitedPortRequest) {
    for (const port of e.ports) port.close()
    return
  }
  if (e.data?.type !== ACP_CLOSED_MESSAGE || !viaPort || (!connection && !connecting)) return
  disconnect()
  handlers.onDisconnect()
})

export const methods = acp.methods
export type { ClientContext } from '@agentclientprotocol/sdk'
import { ErrorCode, runtimeAcpTarget, type RuntimeEndpoint } from '@monkeyai/protocol'
