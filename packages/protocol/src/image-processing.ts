/**
 * [INPUT]: 依赖共享 CodedError；只读取进程状态与 MCP 结果，不加载原生模块。
 * [OUTPUT]: 提供图片状态、一次加载结论、能力错误及严格的跨进程解包。
 * [POS]: 桌面、设计与界面之间的图片降级契约；运行健康状态按执行端隔离。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { CodedError, ErrorCode } from './errors.ts'

export type ImageExecutor = 'desktop_image' | 'design_image'
export type ImageUnavailableReason = 'unsupported_cpu' | 'unsupported_platform' | 'load_failed' | 'probe_failed' | 'runtime_failed'
export type SharpPreflight = { state: 'passed' } | { state: 'failed'; reason: Exclude<ImageUnavailableReason, 'runtime_failed'> }
export type ImageProcessingStatus = { executor: ImageExecutor; instanceId: string; revision: number } & (
  | { state: 'unknown' | 'checking' | 'available' }
  | { state: 'unavailable'; reason: ImageUnavailableReason }
)
export interface DesignFeatures { imageProcessing: ImageProcessingStatus }
export const DESIGN_FEATURES_CHANGED = 'notifications/monkeyai/design/features'

export interface ImageCapabilityFailure {
  schemaVersion: 1
  error: typeof ErrorCode.imageProcessingUnavailable | typeof ErrorCode.imageVectorizationUnavailable
  executor: ImageExecutor
  reason: ImageUnavailableReason
  retryable: false
  submitted?: boolean
  task_id?: string
  source_path?: string
}

export class ImageCapabilityError extends CodedError {
  readonly failure: ImageCapabilityFailure
  constructor(failure: ImageCapabilityFailure, cause?: unknown) {
    super(failure.error, cause)
    this.name = 'ImageCapabilityError'
    this.failure = { ...failure }
  }
}

export function imageUnavailable(executor: ImageExecutor, reason: ImageUnavailableReason, cause?: unknown): ImageCapabilityError {
  return new ImageCapabilityError({ schemaVersion: 1, error: ErrorCode.imageProcessingUnavailable, executor, reason, retryable: false }, cause)
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const executor = (value: unknown): value is ImageExecutor => value === 'desktop_image' || value === 'design_image'
const reasons: readonly string[] = ['unsupported_cpu', 'unsupported_platform', 'load_failed', 'probe_failed', 'runtime_failed']
const reason = (value: unknown): value is ImageUnavailableReason => typeof value === 'string' && reasons.includes(value)
const identifier = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value)
const failureKeys = new Set(['schemaVersion', 'error', 'executor', 'reason', 'retryable', 'submitted', 'task_id', 'source_path'])

export function isSharpPreflight(value: unknown): value is SharpPreflight {
  return record(value) && (value.state === 'passed' || value.state === 'failed' && reason(value.reason) && value.reason !== 'runtime_failed')
}

export function isImageProcessingStatus(value: unknown): value is ImageProcessingStatus {
  return record(value) && executor(value.executor) && identifier(value.instanceId) && Number.isSafeInteger(value.revision) && (value.revision as number) >= 0
    && (['unknown', 'checking', 'available'].includes(String(value.state)) || value.state === 'unavailable' && reason(value.reason))
}

export function imageCapabilityFailure(value: unknown): ImageCapabilityFailure | null {
  if (value instanceof ImageCapabilityError) value = value.failure
  if (!record(value) || Object.keys(value).some(key => !failureKeys.has(key)) || value.schemaVersion !== 1 || value.retryable !== false
    || ![ErrorCode.imageProcessingUnavailable, ErrorCode.imageVectorizationUnavailable].includes(value.error as typeof ErrorCode.imageProcessingUnavailable)
    || !executor(value.executor) || !reason(value.reason)) return null
  if (value.submitted !== undefined && typeof value.submitted !== 'boolean') return null
  if (value.task_id !== undefined && (!identifier(value.task_id) || value.submitted !== true)) return null
  if (value.source_path !== undefined && (typeof value.source_path !== 'string' || !value.source_path || value.source_path.length > 2000
    || /[\\:\x00-\x1f\x7f]/.test(value.source_path) || value.source_path.split('/').some(part => !part || part === '.' || part === '..'))) return null
  return { schemaVersion: 1, error: value.error as ImageCapabilityFailure['error'], executor: value.executor, reason: value.reason, retryable: false,
    ...(value.submitted === undefined ? {} : { submitted: value.submitted }), ...(value.task_id === undefined ? {} : { task_id: value.task_id as string }),
    ...(value.source_path === undefined ? {} : { source_path: value.source_path as string }) }
}

/** UI 包在 result 中，Agent 直接返回；文本回退也只接受这一份严格契约。 */
export function imageCapabilityResultFailure(result: unknown): ImageCapabilityFailure | null {
  if (!record(result) || result.isError !== true) return null
  const unwrap = (value: unknown) => imageCapabilityFailure(record(value) && 'result' in value ? value.result : value)
  const structured = unwrap(result.structuredContent)
  if (structured) return structured
  if (!Array.isArray(result.content)) return null
  const part = result.content.find(item => record(item) && item.type === 'text' && typeof item.text === 'string')
  if (!record(part) || typeof part.text !== 'string' || part.text.length > 8192) return null
  try { return unwrap(JSON.parse(part.text)) } catch { return null }
}
