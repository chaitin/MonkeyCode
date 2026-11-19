/**
 * [INPUT]: 依赖完整设备身份和工作区文件引用。
 * [OUTPUT]: 定义上传槽位、用途预算、文件复用能力和消息附件引用。
 * [POS]: 控制端与执行设备的上传契约；分块字节使用数据通道 HTTP。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { deviceKey, parseDeviceIdentity, parseDeviceFileRef, type DeviceIdentity, type DeviceFileRef } from './devices.ts'
import { ErrorCode } from './errors.ts'
import { MAX_CANVAS_EXPORT_BYTES } from './design-canvas.ts'

export const UPLOAD_FILE_BYTES_MAX = 64 * 1024 * 1024
export const DESIGN_IMPORT_BYTES_MAX = 30 * 1024 * 1024
export const DESIGN_EXPORT_BYTES_MAX = MAX_CANVAS_EXPORT_BYTES
export type UploadPurpose = 'design-import' | 'design-export'
export const uploadFileLimit = (purpose?: UploadPurpose): number => purpose === 'design-export' ? DESIGN_EXPORT_BYTES_MAX : purpose === 'design-import' ? DESIGN_IMPORT_BYTES_MAX : UPLOAD_FILE_BYTES_MAX

export const UPLOAD_CHUNK_BYTES_MAX = 1024 * 1024
export const UPLOAD_SOURCE_PREFIX = 'monkeyai-upload-source:'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function uploadSourceId(uri: unknown): string {
  if (typeof uri !== 'string' || !uri.startsWith(UPLOAD_SOURCE_PREFIX) || !UUID.test(uri.slice(UPLOAD_SOURCE_PREFIX.length))) throw new Error(ErrorCode.uploadSourceUnavailable)
  return uri.slice(UPLOAD_SOURCE_PREFIX.length)
}

export interface UploadRequest {
  purpose?: UploadPurpose
  uploadId: string
  sessionId: string
  name: string
  size: number
  sha256: string
}

export interface UploadSnapshot extends UploadRequest {
  target: DeviceIdentity
  offset: number
  state: 'uploading' | 'completed'
  expiresAt: string
  fileRef?: DeviceFileRef
}

export interface UploadSupport {
  version: 1
  maxFileBytes: number
  maxChunkBytes: number
  slotTtlSeconds: number
  /** 可从当前会话工作区按完整文件引用复制附件。 */
  fileReferences?: boolean
  /** 设计用途沿同一槽位上传；完成返回操作记录，由 operations/get 查询。 */
  design?: { importMaxBytes: number; exportMaxBytes: number }
}

export interface UploadIdentity { sessionId: string; uploadId: string }
export interface UploadCompleteRequest extends UploadIdentity { _meta: { operationId: string } }
export interface UploadedAttachment { browserAnnotation?: import('./browser-annotations').BrowserAnnotation; uploadId: string; name: string; uri?: never; fileRef?: never; canvasNodeId?: never }
export interface ReferencedAttachment { browserAnnotation?: import('./browser-annotations').BrowserAnnotation; fileRef: DeviceFileRef; name: string; uri?: never; uploadId?: never; canvasNodeId?: string }

export function parseUploadRequest(value: unknown): UploadRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(ErrorCode.invalidUploadResponse)
  const row = value as UploadRequest
  if (typeof row.uploadId !== 'string' || !UUID.test(row.uploadId) || typeof row.sessionId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(row.sessionId)) throw new Error(ErrorCode.invalidUploadResponse)
  if (typeof row.name !== 'string' || !row.name || [...row.name].length > 255 || /[\/\\\p{Cc}\ud800-\udfff]/u.test(row.name) || row.name === '.' || row.name === '..') throw new Error(ErrorCode.invalidUploadResponse)
  if (row.purpose !== undefined && row.purpose !== 'design-import' && row.purpose !== 'design-export') throw new Error(ErrorCode.invalidUploadResponse)
  if (!Number.isSafeInteger(row.size) || row.size < 0 || row.size > uploadFileLimit(row.purpose) || typeof row.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(row.sha256)) throw new Error(ErrorCode.invalidUploadResponse)
  return { ...(row.purpose ? { purpose: row.purpose } : {}), uploadId: row.uploadId, sessionId: row.sessionId, name: row.name, size: row.size, sha256: row.sha256 }
}

/** 只校验响应结构与内部作用域；调用方仍须核对原请求的目标、会话和 uploadId。 */
export function parseUploadSnapshot(value: unknown): UploadSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(ErrorCode.invalidUploadResponse)
  const row = value as UploadSnapshot
  const request = parseUploadRequest(row)
  if (!Number.isSafeInteger(row.offset) || row.offset < 0 || row.offset > row.size) throw new Error(ErrorCode.invalidUploadResponse)
  if (typeof row.expiresAt !== 'string' || !Number.isFinite(Date.parse(row.expiresAt)) || !['uploading', 'completed'].includes(row.state)) throw new Error(ErrorCode.invalidUploadResponse)
  const target = parseDeviceIdentity(row.target)
  const fileRef = row.fileRef === undefined ? undefined : parseDeviceFileRef(row.fileRef)
  if (row.state === 'uploading' && fileRef || row.state === 'completed' && (!fileRef || row.offset !== row.size)) throw new Error(ErrorCode.invalidUploadResponse)
  if (fileRef && (deviceKey(fileRef) !== deviceKey(target) || fileRef.sessionId !== row.sessionId || !fileRef.path.startsWith(`.monkeyai/uploads/upload-${row.uploadId}/`))) throw new Error(ErrorCode.invalidUploadResponse)
  return { ...request, target, offset: row.offset, state: row.state, expiresAt: row.expiresAt, ...(fileRef ? { fileRef } : {}) }
}
