import * as acp from '@agentclientprotocol/sdk'
import type { HttpRequestTrace, SessionStateNotification } from '@monkeyai/protocol'
import { ACP_CLOSED_MESSAGE, ACP_PORT_MESSAGE } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { portStream } from './port-stream'

// 前端的 ACP client。桌面端：向宿主要一条 MessagePort 通道；Web 版：以后换 WebSocket，这里其余不变。
// 会话数据的消费者（store）通过 setHandlers 注册回调，避免 service 反向依赖 store。

export type SessionUpdateHandler = (n: acp.SessionNotification) => void
export type PermissionHandler = (req: acp.RequestPermissionRequest) => Promise<acp.RequestPermissionResponse>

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
  reason: string
}
export type QuestionHandler = (req: QuestionRequest) => Promise<QuestionResponse>
export type RequestCancelledHandler = (info: RequestCancelled) => void

let handlers: {
  onUpdate: SessionUpdateHandler
  onSessionState: (state: SessionStateNotification) => void
  onPermission: PermissionHandler
  onQuestion: QuestionHandler
  onRequestCancelled: RequestCancelledHandler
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

let connection: acp.ClientConnection | null = null
let connecting: Promise<acp.ClientContext> | null = null
let pendingAbort: AbortController | null = null
let awaitedPortRequest: string | null = null
let generation = 0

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

/** 建立（或复用）到运行时的连接，返回可发请求的 agent 上下文 */
export function connect(): Promise<acp.ClientContext> {
  if (connection && !connection.signal.aborted) return Promise.resolve(connection.agent)
  if (connection?.signal.aborted) disconnect()
  if (connecting) return connecting
  const current = generation
  const abort = new AbortController()
  pendingAbort = abort
  const active = () => current === generation && !abort.signal.aborted
  let pendingConnection: acp.ClientConnection | null = null
  const received: { port?: MessagePort } = {}
  abort.signal.addEventListener('abort', () => pendingConnection?.close(), { once: true })
  const task = (async () => {
    try {
      const requestId = crypto.randomUUID()
      const portPromise = waitForPort(requestId, abort.signal).then((port) => {
        received.port = port
        return port
      })
      // 同时观察两条失败路径，避免宿主失败后留下未处理的端口超时。
      const [, port] = await Promise.all([Promise.resolve().then(() => host.connectAcp(requestId)), portPromise])
      abort.signal.throwIfAborted()
      const conn = acp
        .client({ name: 'monkeyai-web' })
        .onRequest(acp.methods.client.session.requestPermission, ({ params }) => (active() ? handlers.onPermission(params) : { outcome: { outcome: 'cancelled' as const } }))
        .onNotification(acp.methods.client.session.update, ({ params }) => {
          if (active()) handlers.onUpdate(params)
        })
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
          '_monkeyai/config/changed',
          (p) => p as Record<string, never>,
          () => {
            if (active()) handlers.onConfigChanged()
          },
        )
        .onNotification(
          '_monkeyai/runtime/http',
          (p) => p as HttpRequestTrace,
          ({ params }) => {
            if (!active()) return
            console.info(`[runtime HTTP] ${params.method} ${params.url} → ${params.status ?? params.error} (${params.durationMs} ms)`)
          },
        )
        .connect(portStream(port))
      pendingConnection = conn
      await conn.agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: 'monkeyai-web', version: '0.1.0' },
      })
      abort.signal.throwIfAborted()
      void conn.closed.then(() => {
        if (connection !== conn) return
        disconnect()
        handlers.onDisconnect()
      })
      connection = conn
      return conn.agent
    } catch (error) {
      abort.abort(error)
      received.port?.close()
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
  const conn = connection
  connection = null
  conn?.close()
}

// 宿主说运行时没了：对端进程死掉时 MessagePort 不会触发关闭，只能靠这条通知
window.addEventListener('message', (e: MessageEvent) => {
  if (e.source !== window) return
  if (e.data?.type === ACP_PORT_MESSAGE && e.data.requestId !== awaitedPortRequest) {
    for (const port of e.ports) port.close()
    return
  }
  if (e.data?.type !== ACP_CLOSED_MESSAGE || (!connection && !connecting)) return
  disconnect()
  handlers.onDisconnect()
})

export const methods = acp.methods
export type { ClientContext } from '@agentclientprotocol/sdk'
