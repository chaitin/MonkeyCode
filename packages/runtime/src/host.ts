import { EventEmitter } from 'node:events'
import type { PortLike } from './acp/message-port.ts'
import type { GatewayKey } from '@monkeyai/protocol'

// 运行时与宿主（Electron 主进程）之间的 parentPort 消息协议。运行时不 import Electron。
//   宿主 → 运行时：{type:'init', serverUrl, deviceName, dataKey}   启动参数与 profile 数据密钥（不走环境变量）
//                  {type:'token', id, accessToken}                对 token/request 的回复
//                  {type:'acp'} + ports[0]                        一条 ACP 通道
//                  {type:'logout'}                                退出登录前：撤销这台设备的调用密钥
//   运行时 → 宿主：{type:'ready', version}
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
}

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown; ports?: PortLike[] }) => void): unknown
  postMessage(message: unknown): void
  start?(): void
}

export class HostLink extends EventEmitter {
  private seq = 0
  private pending = new Map<number, (token: string | null) => void>()
  private saves = new Map<number, (error?: string) => void>()
  init: HostInit | null = null
  private readonly port: ParentPort

  constructor(port: ParentPort) {
    super()
    this.port = port
    port.on('message', (e) => {
      const msg = (e.data ?? {}) as { type?: string; id?: number; accessToken?: string | null; error?: string } & Partial<HostInit>
      switch (msg.type) {
        case 'init':
          this.init = {
            serverUrl: msg.serverUrl ?? null,
            userId: msg.userId ?? '',
            deviceName: msg.deviceName ?? 'desktop',
            dataKey: msg.dataKey ?? '',
            gatewayKey: msg.gatewayKey ?? null,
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
    port.start?.()
  }

  ready(version: string): void {
    this.port.postMessage({ type: 'ready', version })
  }

  logoutDone(): void {
    this.port.postMessage({ type: 'logout/done' })
  }

  saveGatewayKey(key: GatewayKey | null): Promise<void> {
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
      this.port.postMessage({ type: 'gateway/save', id, key })
    })
  }

  /** 向宿主要一个当前有效的 access token；宿主负责刷新。拿不到返回 null */
  requestToken(): Promise<string | null> {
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
      this.port.postMessage({ type: 'token/request', id })
    })
  }
}
