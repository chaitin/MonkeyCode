/**
 * [INPUT]: 依赖宿主核验后的发行信息与控制端账号作用域。
 * [OUTPUT]: 定义 Linux 安装入口的可用状态、下载信息与公开命令。
 * [POS]: 设备添加的宿主契约；不接受 renderer 指定下载源，不包含 OAuth。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export type RuntimeInstallReason = 'download_not_configured' | 'signing_not_configured' | 'not_published' | 'invalid_release' | 'release_expired' | 'server_unsupported' | 'network_error'

export interface RuntimeInstallOffer {
  available: true
  version: string
  url: string
  sha256: string
  size: number
  server: string
  serverId: string
  userId: string
  command: string
  localCommand: string
}

export type RuntimeInstallAvailability = RuntimeInstallOffer | { available: false; reason: RuntimeInstallReason }
