/**
 * [INPUT]: 依赖设备目标与运行时端点类型。
 * [OUTPUT]: 提供含可选 runtime 版本的设备目录、别名校验与有期限连接票据的宿主契约。
 * [POS]: 本机身份层到 Desktop main 的数据边界；不传递 OAuth。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DeviceTarget } from './devices.ts'

/** 与服务端别名契约一致：非空白 UTF-8 文本，最多 128 字节，拒绝控制字符。 */
export function isDeviceAlias(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= 128
    && !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value)
    && new TextEncoder().encode(value).length <= 128
}

export interface RemoteDevice {
  target: DeviceTarget
  platform: string
  arch: string
  deploymentMode: '' | 'desktop_managed' | 'standalone'
  runtimeVersion?: string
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
