/**
 * [INPUT]: 依赖资源类型、操作方法及共享错误码。
 * [OUTPUT]: 定义文本资源写入协商与小回执，排除连接器凭据。待审回执按资源 ID 和审核 ID 校验。
 * [POS]: 资源数据写入契约；正文不进入操作结果或控制通道回执。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode } from './errors.ts'

export const RESOURCE_WRITE_MAX_BYTES = 64 * 1024 * 1024
export type ResourceWriteKind = 'rule' | 'skill' | 'expert'
export type ResourceWriteMethod = '_monkeyai/resources/save' | '_monkeyai/resources/skills/create'
export type ResourceWriteReceipt = { kind: ResourceWriteKind; resourceId: string } & (
  { etag: string; approval_id?: never } | { approval_id: string; etag?: never }
)
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
export interface ResourceWriteSupport { version: 1; maxBytes: number; kinds: ResourceWriteKind[] }
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
export const isResourceWriteMethod = (method: string): method is ResourceWriteMethod => method === '_monkeyai/resources/save' || method === '_monkeyai/resources/skills/create'
export function isResourceWriteRequest(method: string, params: unknown): boolean {
  return isResourceWriteMethod(method) && object(params) && (method === '_monkeyai/resources/skills/create' || ['rule', 'skill', 'expert'].includes(String(params.kind)))
}
export function checkedResourceWriteReceipt(method: string, params: Record<string, unknown>, value: unknown): ResourceWriteReceipt {
  const kind = method === '_monkeyai/resources/skills/create' ? 'skill' : params.kind
  if (!object(value) || value.kind !== kind || !uuid(value.resourceId) ||
      typeof params.id === 'string' && params.id.toLowerCase() !== value.resourceId.toLowerCase()) {
    throw new Error(ErrorCode.invalidOperationResponse)
  }
  const confirmed = typeof value.etag === 'string' && /^"[1-9]\d*"$/.test(value.etag) && value.approval_id === undefined
  const pending = uuid(value.approval_id) && value.etag === undefined
  if (!confirmed && !pending) throw new Error(ErrorCode.invalidOperationResponse)
  return value as unknown as ResourceWriteReceipt
}
