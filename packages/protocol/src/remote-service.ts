/**
 * [INPUT]: 依赖设备身份的稳定作用域。
 * [OUTPUT]: 导出本机开关、最近故障、后台重试及服务端撤销待恢复状态。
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
  /** 错误后 runtime 是否继续在后台重试。旧 runtime 省略。 */
  retrying?: boolean
  /** 服务端已确认撤销，直到本机关闭或发布握手确认恢复。 */
  restoreRequired?: boolean
}
