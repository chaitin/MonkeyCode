/**
 * [INPUT]: 依赖完整设备身份与跨平台绝对路径约定。
 * [OUTPUT]: 定义目录浏览、单层创建请求、能力协商和响应校验。
 * [POS]: 创建会话前的目录协议；控制端保留执行设备返回的路径，不解析为本机路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { deviceKey, parseDeviceIdentity, type DeviceIdentity } from './devices.ts'
import { ErrorCode } from './errors.ts'

export const DIRECTORY_PAGE_ENTRIES = 100
export const DIRECTORY_PATH_BYTES = 16 * 1024
export interface DirectoryRequest { path?: string; offset?: number; revision?: string }
export interface DirectoryCreateRequest { path: string; name: string }
export interface DirectoryCreated { target: DeviceIdentity; path: string }
export interface DirectoryChoice { name: string; path: string; home?: boolean }
export interface DirectorySupport { version: 1; maxPageEntries: number; canCreate?: boolean }
export interface DirectoryPage {
  target: DeviceIdentity
  path: string
  parent: string | null
  revision: string
  roots: DirectoryChoice[]
  entries: DirectoryChoice[]
  nextOffset: number | null
}

const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
function absolute(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !/[\0\r\n\uD800-\uDFFF]/u.test(value) && new TextEncoder().encode(value).length <= DIRECTORY_PATH_BYTES && (value.startsWith('/') || /^[a-z]:[\\/]/i.test(value) || /^\\\\[^\\/]+\\[^\\/]+(?:\\|$)/.test(value))
}
function choice(value: unknown): DirectoryChoice {
  if (!object(value) || typeof value.name !== 'string' || !value.name || value.name.length > 1024 || !absolute(value.path) || (value.home !== undefined && typeof value.home !== 'boolean')) throw new Error(ErrorCode.invalidDirectoryResponse)
  return { name: value.name, path: value.path, ...(value.home ? { home: true } : {}) }
}
export function checkedDirectoryCreated(value: unknown, expected: DeviceIdentity): DirectoryCreated {
  if (!object(value) || !absolute(value.path)) throw new Error(ErrorCode.invalidDirectoryResponse)
  const target = parseDeviceIdentity(value.target)
  if (deviceKey(target) !== deviceKey(expected)) throw new Error(ErrorCode.deviceTargetChanged)
  return { target, path: value.path }
}
export function checkedDirectoryPage(value: unknown, expected: DeviceIdentity, offset = 0): DirectoryPage {
  if (!object(value) || !absolute(value.path) || (value.parent !== null && !absolute(value.parent)) || typeof value.revision !== 'string' || !value.revision || value.revision.length > 128 || !Array.isArray(value.roots) || value.roots.length > 32 || !Array.isArray(value.entries) || value.entries.length > DIRECTORY_PAGE_ENTRIES || (value.nextOffset !== null && (!Number.isSafeInteger(value.nextOffset) || Number(value.nextOffset) <= offset))) throw new Error(ErrorCode.invalidDirectoryResponse)
  const target = parseDeviceIdentity(value.target)
  if (deviceKey(target) !== deviceKey(expected)) throw new Error(ErrorCode.deviceTargetChanged)
  const roots = value.roots.map(choice), entries = value.entries.map(choice)
  if (new Set(entries.map(entry => entry.path)).size !== entries.length) throw new Error(ErrorCode.invalidDirectoryResponse)
  return { target, path: value.path, parent: value.parent as string | null, revision: value.revision, roots, entries, nextOffset: value.nextOffset as number | null }
}
