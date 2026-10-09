/**
 * [INPUT]: 依赖现有 ACP 连接和协议方法表。
 * [OUTPUT]: 提供getReportingStatus 查询。
 * [POS]: 前端到 runtime 的统计查询边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MONKEYAI_METHODS as M, type ReportingStatus } from '@monkeyai/protocol'
import { connect } from '@/services/acp'

export async function getReportingStatus(): Promise<ReportingStatus> {
  return (await connect()).request(M.reportingStatus.name, {})
}
