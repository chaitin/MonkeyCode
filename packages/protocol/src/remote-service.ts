/**
 * [INPUT]: 依赖设备身份的稳定作用域。
 * [OUTPUT]: 导出本机远程服务状态与开关契约，不包含连接秘密。
 * [POS]: runtime、Desktop main 和设置界面的远程访问状态边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DeviceIdentity } from './devices.ts'

export type RemoteServicePhase = 'idle' | 'checking' | 'disabled' | 'connecting' | 'online' | 'revocation_pending' | 'unsupported' | 'paused' | 'error'

export interface DeviceExecutionState {
  identity: DeviceIdentity
  publicKey: string
  enabled: boolean
  pendingRevoke: boolean
  generation: number
  registrationVersion: number
  grantVersion: number
}

export interface RemoteServiceStatus {
  clock?: { usable: boolean; server_time: string; clock_offset_ms: number; rtt_ms: number; time_uncertainty_ms: number; time_reference_age_ms: number }
  phase: RemoteServicePhase
  supported: boolean
  device?: DeviceExecutionState
  reason?: string
}
