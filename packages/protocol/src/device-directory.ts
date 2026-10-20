/**
 * [INPUT]: 依赖设备目标与运行时端点类型。
 * [OUTPUT]: 提供设备目录与有期限连接票据的宿主契约。
 * [POS]: 本机身份层到 Desktop main 的数据边界；不传递 OAuth。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DeviceTarget } from './devices.ts'

export interface RemoteDevice {
  target: DeviceTarget
  platform: string
  arch: string
  deploymentMode: '' | 'desktop_managed' | 'standalone'
  status: 'online' | 'offline' | 'auth_required' | 'draining' | 'updating' | 'incompatible' | 'revoked'
  accessState: 'enabled' | 'disabled' | 'revoked'
  executionSupported: boolean
  compatible: boolean
}
export interface DeviceDirectory {
  supported: boolean
  serverId?: string
  devices: RemoteDevice[]
}
export interface DeviceTicket {
  connectionId: string
  machineId: string
  httpBase: string
  /** 仅校验签发接口返回的文件链接；由本机身份层从受信任发现附加，不作为请求目的地。 */
  filesOrigin?: string
  token: string
  version: number
  remainingMs: number
  scopes: string[]
}
