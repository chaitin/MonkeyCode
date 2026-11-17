/**
 * [INPUT]: 无依赖，只有纯类型。
 * [OUTPUT]: 提供手机配对的一次会话、阶段与二维码文案键的类型。
 * [POS]: features/pairing 的公共类型；状态层、面板与弹窗都从这里取，避免互相 import。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/** 配对阶段；`creating` / `waiting` 只出现在二维码尚未展示或等待扫码时。 */
export type PairingPhase = 'creating' | 'waiting' | 'joined' | 'approved' | 'done' | 'expired' | 'denied' | 'error'

/** 一次配对会话；`qrPayload` 与 `secret` 只活在内存里，不落盘。 */
export interface PairingSession {
  pairingId: string
  qrPayload: string
  expiresAt: number
  refreshAt: number
  /** 服务端给出的可扫时长，用于把换新点固定在中点。 */
  ttl: number
  joined: boolean
}
