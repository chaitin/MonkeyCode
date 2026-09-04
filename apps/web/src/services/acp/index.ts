import * as acp from '@agentclientprotocol/sdk'
import { ACP_PORT_MESSAGE } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { portStream } from './port-stream'

// 前端的 ACP client。桌面端：向宿主要一条 MessagePort 通道；Web 版：以后换 WebSocket，这里其余不变。
// 会话数据的消费者（store）通过 setHandlers 注册回调，避免 service 反向依赖 store。

export type SessionUpdateHandler = (n: acp.SessionNotification) => void
export type PermissionHandler = (req: acp.RequestPermissionRequest) => Promise<acp.RequestPermissionResponse>

let handlers: { onUpdate: SessionUpdateHandler; onPermission: PermissionHandler } = {
  onUpdate: () => {},
  onPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
}
export function setHandlers(h: typeof handlers): void {
  handlers = h
}

let connection: acp.ClientConnection | null = null
let connecting: Promise<acp.ClientContext> | null = null

function waitForPort(): Promise<MessagePort> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      window.removeEventListener('message', onMessage)
      reject(new Error('acp port timeout'))
    }, 25_000)
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type !== ACP_PORT_MESSAGE || !e.ports[0]) return
      clearTimeout(timer)
      window.removeEventListener('message', onMessage)
      resolve(e.ports[0])
    }
    window.addEventListener('message', onMessage)
  })
}

/** 建立（或复用）到运行时的连接，返回可发请求的 agent 上下文 */
export function connect(): Promise<acp.ClientContext> {
  if (connection && !connection.signal.aborted) return Promise.resolve(connection.agent)
  if (connecting) return connecting
  connecting = (async () => {
    const portPromise = waitForPort()
    await host.connectAcp()
    const port = await portPromise
    const conn = acp
      .client({ name: 'monkeyai-web' })
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) => handlers.onPermission(params))
      .onNotification(acp.methods.client.session.update, ({ params }) => handlers.onUpdate(params))
      .connect(portStream(port))
    await conn.agent.request(acp.methods.agent.initialize, {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: 'monkeyai-web', version: '0.1.0' },
    })
    void conn.closed.then(() => {
      if (connection === conn) connection = null
    })
    connection = conn
    return conn.agent
  })()
  connecting.finally(() => {
    connecting = null
  })
  return connecting
}

/** 账号切换后运行时会重启，旧通道作废 */
export function disconnect(): void {
  connection?.close()
  connection = null
}

export const methods = acp.methods
export type { ClientContext } from '@agentclientprotocol/sdk'
