import { EventEmitter } from 'node:events'
import type { PortLike } from './acp/message-port.ts'
import { FEEDBACK_PLATFORMS, type FeedbackPlatform, type GatewayKey } from '@monkeyai/protocol'

// 运行时与宿主（Electron 主进程）之间的 parentPort 消息协议。运行时不 import Electron。
//   宿主 → 运行时：{type:'init', serverUrl, deviceName, dataKey, clientVersion, platform, webOrigin}
//                                                                  启动参数与 profile 数据密钥（不走环境变量）；webOrigin 是页面来源，本机 HTTP 面只放行它
//                  {type:'token', id, accessToken}                对 token/request 的回复
//                  {type:'acp'} + ports[0]                        一条 ACP 通道（MessagePort；本机 HTTP 面起不来时页面退回这条）
//                  {type:'logout'}                                退出登录前：撤销这台设备的调用密钥
//   运行时 → 宿主：{type:'ready', version, http?: {port, token}}  http 是本机 HTTP 面，起不来时缺省
//                  {type:'token/request', id}                     要一个当前可用的 access token
//                  {type:'logout/done'}

export interface HostInit {
  serverUrl: string | null
  userId: string
  deviceName: string
  gatewayKey: GatewayKey | null
  /** base64 的 32 字节数据密钥，用于本机 MCP 凭据 */
  dataKey: string
  /** 密钥只在本进程内存里（stdio 模式没有 MONKEYAI_DATA_KEY）：不允许写任何加密文件 */
  ephemeralDataKey?: boolean
  /** 宿主应用版本，随反馈等上报进服务端的 client_version；未打包为 dev，stdio 模式为 stdio */
  clientVersion: string
  /** 宿主平台，取值与服务端一致 */
  platform: FeedbackPlatform
  /** 页面来源（打包后 app://monkeyai，开发时是 dev server）；本机 HTTP 面只放行这个来源的浏览器请求 */
  webOrigin?: string
}

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown; ports?: PortLike[] }) => void): unknown
  on(event: 'close', listener: () => void): unknown
  postMessage(message: unknown): void
  start?(): void
}

export class HostLink extends EventEmitter {
  private closed = false
  private seq = 0
  private pending = new Map<number, (token: string | null) => void>()
  private saves = new Map<number, (error?: string) => void>()
  init: HostInit | null = null
  private readonly port: ParentPort

  constructor(port: ParentPort) {
    super()
    this.port = port
    port.on('message', (e) => {
      if (this.closed) return
      const msg = (e.data ?? {}) as { type?: string; id?: number; accessToken?: string | null; error?: string } & Partial<HostInit>
      switch (msg.type) {
        case 'init':
          this.init = {
            serverUrl: msg.serverUrl ?? null,
            userId: msg.userId ?? '',
            deviceName: msg.deviceName ?? 'desktop',
            dataKey: msg.dataKey ?? '',
            gatewayKey: msg.gatewayKey ?? null,
            clientVersion: typeof msg.clientVersion === 'string' && msg.clientVersion ? msg.clientVersion : 'unknown',
            platform: (FEEDBACK_PLATFORMS as readonly string[]).includes(msg.platform ?? '') ? msg.platform! : 'desktop',
            ...(typeof msg.webOrigin === 'string' && msg.webOrigin ? { webOrigin: msg.webOrigin } : {}),
          }
          this.emit('init', this.init)
          return
        case 'token':
          this.pending.get(msg.id ?? -1)?.(msg.accessToken ?? null)
          this.pending.delete(msg.id ?? -1)
          return
        case 'acp': {
          const p = e.ports?.[0]
          if (p) this.emit('acp', p)
          return
        }
        case 'gateway/saved':
          this.saves.get(msg.id ?? -1)?.(msg.error)
          this.saves.delete(msg.id ?? -1)
          return
        case 'logout':
          this.emit('logout')
          return
        default:
          return
      }
    })
    port.on('close', () => this.close())
    port.start?.()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const resolve of this.pending.values()) resolve(null)
    this.pending.clear()
    for (const finish of this.saves.values()) finish('Host connection closed')
    this.saves.clear()
    this.emit('close')
  }

  ready(version: string, http?: { port: number; token: string }): void {
    if (!this.closed) this.port.postMessage({ type: 'ready', version, ...(http ? { http } : {}) })
  }

  logoutDone(): void {
    if (!this.closed) this.port.postMessage({ type: 'logout/done' })
  }

  saveGatewayKey(key: GatewayKey | null): Promise<void> {
    if (this.closed) return Promise.reject(new Error('Host connection closed'))
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.saves.delete(id)
        reject(new Error('Gateway credential save timed out'))
      }, 15_000)
      this.saves.set(id, (error) => {
        clearTimeout(timer)
        error ? reject(new Error(error)) : resolve()
      })
      try { this.port.postMessage({ type: 'gateway/save', id, key }) }
      catch { this.saves.get(id)?.('Host connection closed'); this.saves.delete(id) }
    })
  }

  /** 向宿主要一个当前有效的 access token；宿主负责刷新。拿不到返回 null */
  requestToken(): Promise<string | null> {
    if (this.closed) return Promise.resolve(null)
    const id = ++this.seq
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve(null)
      }, 15_000)
      this.pending.set(id, (token) => {
        clearTimeout(timer)
        resolve(token)
      })
      try { this.port.postMessage({ type: 'token/request', id }) }
      catch { this.pending.get(id)?.(null); this.pending.delete(id) }
    })
  }
}
