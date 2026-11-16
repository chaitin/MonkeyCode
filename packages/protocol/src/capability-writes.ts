/**
 * [INPUT]: 依赖能力工具身份与 JSON 业务小回执。
 * [OUTPUT]: 定义持久能力命令、正文预算和回执验证。
 * [POS]: Web 与 runtime 数据通道的契约；不通过 ACP 承载大正文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const CAPABILITY_INVOKE_METHOD = '_monkeyai/capabilities/invoke'
export const CAPABILITY_WRITE_MAX_BYTES = 20 * 1024 * 1024
export const CAPABILITY_PENDING_MAX_BYTES = 64 * 1024 * 1024
export interface CapabilityWriteReceipt { sessionId: string; server: string; tool: string; value: { value: unknown; canvas?: boolean; revision?: number } }
export function checkedCapabilityReceipt(params: Record<string, unknown>, value: unknown): CapabilityWriteReceipt {
  const r = value as CapabilityWriteReceipt | null
  if (!r || r.sessionId !== params.sessionId || r.server !== params.server || r.tool !== params.tool || !r.value || !Object.hasOwn(r.value, 'value')) throw new Error('invalid_operation_response')
  if (r.value.canvas !== undefined && r.value.canvas !== true || r.value.canvas === true && (!Number.isSafeInteger(r.value.revision) || Number(r.value.revision) < 0)) throw new Error('invalid_operation_response')
  return r
}
