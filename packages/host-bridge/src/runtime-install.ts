/**
 * [INPUT]: 依赖宿主核验后的发行信息与控制端账号作用域。
 * [OUTPUT]: 定义安装可用状态和下载结果；下载成功后返回绑定实际文件名的离线命令。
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
}

export type RuntimeInstallAvailability = RuntimeInstallOffer | { available: false; reason: RuntimeInstallReason }
export type RuntimeInstallDownloadResult = { saved: false } | { saved: true; localCommand: string }
