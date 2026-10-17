/**
 * [INPUT]: 依赖共享错误码与标准 JSON、URL 字符串规则。
 * [OUTPUT]: 提供设备身份、窗口目标、文件引用及跨设备缓存键校验。
 * [POS]: 客户端和宿主的设备作用域边界；机器标识只定位目标，不提供访问权限。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode } from './errors.ts'

export const DEVICE_UUID_PATTERN = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
export const DEVICE_SESSION_PATTERN = '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$'
const UUID = new RegExp(DEVICE_UUID_PATTERN)
const SESSION = new RegExp(DEVICE_SESSION_PATTERN)

/** issuer 已确认后才使用 serverId；旧服务端继续使用现有本机连接。 */
export interface DeviceIdentity {
  serverId: string
  userId: string
  machineId: string
}

export interface DeviceTarget extends DeviceIdentity {
  transport: 'local' | 'relay'
  name: string
}

/** path 是未做 URL 编码的工作区相对路径，分隔符统一为 /。 */
export interface DeviceFileRef extends DeviceIdentity {
  sessionId: string
  path: string
}

const identityProperties = {
  serverId: { type: 'string', pattern: DEVICE_UUID_PATTERN },
  userId: { type: 'string', pattern: DEVICE_UUID_PATTERN },
  machineId: { type: 'string', pattern: DEVICE_UUID_PATTERN },
} as const
const identityFields = ['serverId', 'userId', 'machineId'] as const

export const DEVICE_IDENTITY_SCHEMA = {
  type: 'object', properties: identityProperties, required: identityFields, additionalProperties: false,
} as const
export const DEVICE_TARGET_SCHEMA = {
  type: 'object',
  properties: { ...identityProperties, transport: { enum: ['local', 'relay'] }, name: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[^\\u0000-\\u001f\\u007f\\ud800-\\udfff]+$' } },
  required: [...identityFields, 'transport', 'name'], additionalProperties: false,
} as const
export const DEVICE_FILE_REF_SCHEMA = {
  type: 'object',
  properties: {
    ...identityProperties,
    sessionId: { type: 'string', pattern: DEVICE_SESSION_PATTERN },
    path: { type: 'string', minLength: 1, maxLength: 4096, pattern: '^[^\\\\\\u0000-\\u001f\\u007f\\ud800-\\udfff]+$', not: { pattern: '^/|/$|//|^[a-zA-Z]:|(^|/)\\.{1,2}(/|$)' } },
  },
  required: [...identityFields, 'sessionId', 'path'], additionalProperties: false,
} as const

function object(value: unknown, fields: readonly string[], code: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(code)
  const row = value as Record<string, unknown>
  if (Object.keys(row).some(key => !fields.includes(key)) || fields.some(key => !Object.hasOwn(row, key))) throw new Error(code)
  return row
}

function identity(row: Record<string, unknown>, code: string): DeviceIdentity {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(code)
  for (const key of identityFields) if (typeof row[key] !== 'string' || !UUID.test(row[key])) throw new Error(code)
  return { serverId: (row.serverId as string).toLowerCase(), userId: (row.userId as string).toLowerCase(), machineId: (row.machineId as string).toLowerCase() }
}

export function parseDeviceIdentity(value: unknown): DeviceIdentity {
  return identity(object(value, identityFields, ErrorCode.invalidDeviceTarget), ErrorCode.invalidDeviceTarget)
}

export function parseDeviceTarget(value: unknown): DeviceTarget {
  const code = ErrorCode.invalidDeviceTarget
  const row = object(value, [...identityFields, 'transport', 'name'], code)
  if (row.transport !== 'local' && row.transport !== 'relay') throw new Error(code)
  if (typeof row.name !== 'string' || !row.name || [...row.name].length > 128 || /[\u0000-\u001f\u007f\ud800-\udfff]/u.test(row.name)) throw new Error(code)
  return { ...identity(row, code), transport: row.transport, name: row.name }
}

export function parseDeviceFileRef(value: unknown): DeviceFileRef {
  const code = ErrorCode.invalidDeviceFileRef
  const row = object(value, [...identityFields, 'sessionId', 'path'], code)
  if (typeof row.sessionId !== 'string' || !SESSION.test(row.sessionId)) throw new Error(code)
  if (typeof row.path !== 'string' || !row.path || [...row.path].length > 4096 || /^[a-zA-Z]:/.test(row.path) || /[\\\u0000-\u001f\u007f\ud800-\udfff]/u.test(row.path)) throw new Error(code)
  if (row.path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(code)
  return { ...identity(row, code), sessionId: row.sessionId, path: row.path }
}

/** 每个部分独立编码，避免路径或会话名中的分隔符混淆缓存作用域。 */
export function deviceKey(value: DeviceIdentity): string {
  const id = identity(value as unknown as Record<string, unknown>, ErrorCode.invalidDeviceTarget)
  return JSON.stringify([id.serverId, id.userId, id.machineId])
}

export function deviceFileKey(value: DeviceFileRef): string {
  const ref = parseDeviceFileRef(value)
  return JSON.stringify([ref.serverId, ref.userId, ref.machineId, ref.sessionId, ref.path])
}

export function sameDevice(a: DeviceIdentity, b: DeviceIdentity): boolean {
  return deviceKey(a) === deviceKey(b)
}
