/**
 * [INPUT]: 依赖完整设备键、本机附件引用和严格记录数据库。
 * [OUTPUT]: 保存用途、上传标识与已确认结果，重载后仍可查询同一槽位。
 * [POS]: 控制端上传恢复记录；不保存 ticket、本机路径或文件正文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { deviceKey, ErrorCode, parseDeviceIdentity, parseUploadRequest, parseUploadSnapshot, uploadSourceId, type UploadPurpose, type DeviceIdentity, type UploadSnapshot } from '@monkeyai/protocol'
import { RecordDatabase } from './record-database'

export interface ClientUpload {
  version: 1
  purpose?: UploadPurpose
  key: string
  target: DeviceIdentity
  sessionId: string
  uri: string
  uploadId: string
  name: string
  size: number
  sha256: string
  created: boolean
  completed?: UploadSnapshot
}
export interface UploadStorage {
  list(target: DeviceIdentity): Promise<ClientUpload[]>
  put(entry: ClientUpload): Promise<void>
  remove(key: string): Promise<void>
}
export const uploadKey = (target: DeviceIdentity, sessionId: string, uri: string): string => JSON.stringify([deviceKey(target), sessionId, uri])

function checked(value: unknown): ClientUpload {
  if (!value || typeof value !== 'object') throw new Error(ErrorCode.uploadStorageUnavailable)
  const row = value as ClientUpload, target = parseDeviceIdentity(row.target)
  if (row.version !== 1 || typeof row.sessionId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(row.sessionId) || typeof row.uri !== 'string' || !/^monkeyai-upload-source:[0-9a-f-]{36}$/.test(row.uri) || row.key !== uploadKey(target, row.sessionId, row.uri) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(row.uploadId) || typeof row.created !== 'boolean') throw new Error(ErrorCode.uploadStorageUnavailable)
  uploadSourceId(row.uri)
  parseUploadRequest(row)
  if (row.completed) {
    const completed = parseUploadSnapshot(row.completed)
    if (completed.state !== 'completed' || completed.purpose !== row.purpose || completed.uploadId !== row.uploadId || completed.sessionId !== row.sessionId || completed.size !== row.size || completed.sha256 !== row.sha256 || deviceKey(completed.target) !== deviceKey(target)) throw new Error(ErrorCode.uploadStorageUnavailable)
  }
  return { ...row, target }
}

export class IndexedUploadStorage implements UploadStorage {
  private readonly database = new RecordDatabase('monkeyai-uploads', 'slots', ErrorCode.uploadStorageUnavailable)
  async list(target: DeviceIdentity): Promise<ClientUpload[]> {
    try { return (await this.database.list()).map(checked).filter(entry => deviceKey(entry.target) === deviceKey(target)) }
    catch { throw new Error(ErrorCode.uploadStorageUnavailable) }
  }
  async put(entry: ClientUpload): Promise<void> {
    try { await this.database.put(checked(entry)) } catch { throw new Error(ErrorCode.uploadStorageUnavailable) }
  }
  async remove(key: string): Promise<void> { await this.database.remove(key) }
}
