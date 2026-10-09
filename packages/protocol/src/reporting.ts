/**
 * [INPUT]: 依赖runtime 上报状态响应契约。
 * [OUTPUT]: 提供ReportingStatus 类型。
 * [POS]: 前端只读统计状态；不包含报告正文或凭据。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
/** 运行时统计同步状态；费用和网关用量以服务端为准。 */
export interface ReportingStatus {
  enabled: boolean
  policyKnown: boolean
  pendingTurns: number
  pendingSessions: number
  pendingBytes: number
  heldSessions: number
  lastSuccess?: string
  error?: string
  warning: boolean
}
