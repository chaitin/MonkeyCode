/**
 * [INPUT]: 依赖纯图片错误契约及有界字节数组。
 * [OUTPUT]: 定义三个 worker 操作、预算及请求响应校验。
 * [POS]: 桌面内部的像素 IPC；不接受路径、URL 或任意原生方法。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { isSharpPreflight, type ImageCapabilityFailure, type SharpPreflight } from '@monkeyai/protocol'

export const IMAGE_LIMITS = { probeMs: 10_000, workMs: 30_000, idleMs: 30_000, stopMs: 3_000, queue: 4, bytes: 64 * 1024 * 1024, queueBytes: 128 * 1024 * 1024, pixels: 100_000_000 } as const
export type ImageJob = { type: 'probe' }
  | { type: 'preparePptxImages'; source: Uint8Array; rendered: Uint8Array }
  | { type: 'prepareBrowserPreview'; png: Uint8Array; width: number; height: number }
export interface ImageResults {
  probe: SharpPreflight
  preparePptxImages: { sourceBitmap: Uint8Array; renderedBitmap: Uint8Array; sourcePng: Uint8Array }
  prepareBrowserPreview: { mimeType: 'image/png' | 'image/jpeg'; data: Uint8Array }
}
export interface ImageWorkerRequest { version: 1; generation: number; requestId: string; timeoutMs: number; job: ImageJob }
export type ImageWorkerResponse = { version: 1; generation: number; requestId: string } & (
  | { ok: true; result: ImageResults[keyof ImageResults] }
  | { ok: false; error: ImageCapabilityFailure | { code: ImageJobErrorCode } }
)
export type ImageJobErrorCode = 'image_resource_limit' | 'image_request_invalid' | 'image_queue_full' | 'image_queue_timeout' | 'image_cancelled' | 'image_operation_timeout' | 'image_input_invalid' | 'canvas_preview_blank' | 'html_preview_unavailable'
export function imageJobError(code: ImageJobErrorCode): Error & { code: ImageJobErrorCode } { return Object.assign(new Error(code), { code }) }
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object'
const bytes = (value: unknown): value is Uint8Array => value instanceof Uint8Array && value.byteLength > 0 && value.byteLength <= IMAGE_LIMITS.bytes
const dimension = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 64 && value <= 16_384

export function imageJobBytes(job: ImageJob): number { return job.type === 'probe' ? 0 : job.type === 'preparePptxImages' ? job.source.byteLength + job.rendered.byteLength : job.png.byteLength }
export function isImageJob(value: unknown): value is ImageJob {
  if (!record(value)) return false
  if (value.type === 'probe') return Object.keys(value).length === 1
  if (value.type === 'preparePptxImages') return bytes(value.source) && bytes(value.rendered) && value.source.byteLength + value.rendered.byteLength <= IMAGE_LIMITS.bytes
  return value.type === 'prepareBrowserPreview' && bytes(value.png) && dimension(value.width) && dimension(value.height) && value.width * value.height <= IMAGE_LIMITS.pixels
}
export function isImageRequest(value: unknown): value is ImageWorkerRequest {
  return record(value) && value.version === 1 && Number.isSafeInteger(value.generation) && (value.generation as number) > 0
    && typeof value.requestId === 'string' && value.requestId.length > 0 && value.requestId.length <= 128
    && typeof value.timeoutMs === 'number' && Number.isFinite(value.timeoutMs) && value.timeoutMs > 0 && value.timeoutMs <= IMAGE_LIMITS.workMs && isImageJob(value.job)
}
export function isImageResult<T extends ImageJob['type']>(type: T, value: unknown): value is ImageResults[T] {
  if (type === 'probe') return isSharpPreflight(value)
  if (!record(value)) return false
  if (type === 'prepareBrowserPreview') return ['image/png', 'image/jpeg'].includes(String(value.mimeType)) && bytes(value.data)
  return bytes(value.sourceBitmap) && value.sourceBitmap.byteLength === 960 * 540 * 3 && bytes(value.renderedBitmap) && value.renderedBitmap.byteLength === 960 * 540 * 3
    && bytes(value.sourcePng) && value.sourceBitmap.byteLength + value.renderedBitmap.byteLength + value.sourcePng.byteLength <= IMAGE_LIMITS.bytes
}
