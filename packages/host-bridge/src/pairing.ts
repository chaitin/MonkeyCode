/**
 * [INPUT]: 依赖无；只有纯类型。
 * [OUTPUT]: 提供手机配对的会话、设备摘要、状态与宿主接口。
 * [POS]: 设置页与主进程之间的配对契约；secret 只用于展示二维码，不落盘。
 * [PROTOCOL]: 与服务端 api/agent.yaml 的 /oauth/pairing* 一一对应；见 docs/PAIRING-SERVER.md。
 */

/** 一次配对会话。secret 与 qrPayload 只活在内存里，不进日志、不写偏好。 */
export interface PairingSession {
  pairingId: string
  secret: string
  /** `monkeyai-mobile://pair/scan?v=1&server=...&id=...&secret=...` */
  qrPayload: string
  /** 二维码可扫窗口，服务端当前固定 60 秒。 */
  expiresIn: number
}

/** 手机加入后上报的摘要，只用于让桌面用户核对设备。 */
export interface PairingDevice {
  displayName: string
  platform: string
  osVersion: string
}

export type PairingPhase = 'pending' | 'joined' | 'approved' | 'consumed' | 'denied' | 'expired'

export interface PairingStatus {
  pairingId: string
  status: PairingPhase
  /** UTC RFC3339；界面按它做倒计时，不用本地推算。 */
  expiresAt: string
  device?: PairingDevice
}

export interface PairingHost {
  create(): Promise<PairingSession>
  status(pairingId: string): Promise<PairingStatus>
  approve(pairingId: string, userCode: string): Promise<void>
  /** 丢弃本地会话；服务端记录随 TTL 过期。 */
  cancel(pairingId: string): Promise<void>
}
