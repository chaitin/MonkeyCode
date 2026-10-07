import { EventEmitter } from 'node:events'
import { FEEDBACK_PLATFORMS, type FeedbackPlatform } from '@monkeyai/protocol'
import { isCredentialHandoff, type CredentialHandoff } from './identity/identity.ts'

// 运行时与宿主（Electron 主进程）之间的 parentPort 消息，只剩启动这一来一回；其余都走本机 HTTP 面上的 ACP。运行时不 import Electron。
//   宿主 → 运行时：{type:'init', serverUrl, userId, deviceName, dataKey, clientVersion, platform, webOrigin, credentials?}
//                  启动参数与 profile 数据密钥（不走环境变量）；webOrigin 是页面来源，本机 HTTP 面只放行它；
//                  credentials 是刚登录的 token（或旧版本存在宿主那边的凭据），runtime 收进自己的凭据文件后宿主就删掉
//   运行时 → 宿主：{type:'ready', version, http: {port, token}}   本机 HTTP 面的地址；收到它说明 credentials 已经落盘

export interface HostInit {
  serverUrl: string | null
  userId: string
  deviceName: string
  /** base64 的 32 字节数据密钥，用于凭据文件与本机 MCP */
  dataKey: string
  /** 密钥只在本进程内存里（stdio 模式没有 MONKEYAI_DATA_KEY）：不允许写任何加密文件 */
  ephemeralDataKey?: boolean
  /** 宿主应用版本，随反馈等上报进服务端的 client_version；未打包为 dev，stdio 模式为 stdio */
  clientVersion: string
  /** 宿主平台，取值与服务端一致 */
  platform: FeedbackPlatform
  /** 页面来源（打包后 app://monkeyai，开发时是 dev server）；本机 HTTP 面只放行这个来源的浏览器请求 */
  webOrigin?: string
  credentials?: CredentialHandoff
}

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown
  on(event: 'close', listener: () => void): unknown
  postMessage(message: unknown): void
  start?(): void
}

export class HostLink extends EventEmitter {
  private closed = false
  init: HostInit | null = null
  private readonly port: ParentPort

  constructor(port: ParentPort) {
    super()
    this.port = port
    port.on('message', (e) => {
      if (this.closed) return
      const msg = (e.data ?? {}) as { type?: string } & Partial<HostInit>
      if (msg.type !== 'init') return
      this.init = {
        serverUrl: msg.serverUrl ?? null,
        userId: msg.userId ?? '',
        deviceName: msg.deviceName ?? 'desktop',
        dataKey: msg.dataKey ?? '',
        clientVersion: typeof msg.clientVersion === 'string' && msg.clientVersion ? msg.clientVersion : 'unknown',
        platform: (FEEDBACK_PLATFORMS as readonly string[]).includes(msg.platform ?? '') ? msg.platform! : 'desktop',
        ...(typeof msg.webOrigin === 'string' && msg.webOrigin ? { webOrigin: msg.webOrigin } : {}),
        ...(isCredentialHandoff(msg.credentials) ? { credentials: msg.credentials } : {}),
      }
      this.emit('init', this.init)
    })
    port.on('close', () => this.close())
    port.start?.()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.emit('close')
  }

  ready(version: string, http: { port: number; token: string }): void {
    if (!this.closed) this.port.postMessage({ type: 'ready', version, http })
  }
}
