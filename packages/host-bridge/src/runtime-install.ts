/**
 * [INPUT]: 依赖宿主核验后的发行信息与控制端账号作用域。
 * [OUTPUT]: 定义 Linux x64/arm64 安装目标、可用状态和下载结果；离线命令绑定实际文件名与目标架构。
 * [POS]: 设备添加的宿主契约；不接受 renderer 指定下载源，不包含 OAuth。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export type RuntimeInstallReason = 'download_not_configured' | 'signing_not_configured' | 'not_published' | 'invalid_release' | 'release_expired' | 'server_unsupported' | 'network_error'
export type RuntimeInstallArch = 'x64' | 'arm64'

export interface RuntimeInstallOffer {
  available: true
  arch: RuntimeInstallArch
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
