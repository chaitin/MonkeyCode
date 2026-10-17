/**
 * [INPUT]: 依赖设备 UUID 规则、共享错误码与标准文本编码 API。
 * [OUTPUT]: 提供含协议能力的握手结构、Schema、版本列表校验和规范签名输入。
 * [POS]: 客户端与 Go 中转的握手契约；私钥签名仍由执行设备持有者完成。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode } from './errors.ts'
import { DEVICE_UUID_PATTERN } from './devices.ts'

export const DEVICE_TUNNEL_VERSION = 1
export const DEVICE_PROOF_PURPOSE = 'monkeyai.endpoint.proof.v1'
export const DEVICE_HANDSHAKE_BYTES = 64 * 1024
export const DEVICE_CHALLENGE_TTL_MS = 60_000
export const DEVICE_PROTOCOL_VERSIONS_MAX = 8
export const DEVICE_PROTOCOL_VERSION_MAX = 65535
export interface DeviceProtocols { acp: number[]; runtime_api: number[] }
export interface DeviceHello {
  type: 'hello'
  tunnel_version: 1
  channel_kind: 'control' | 'data'
  intent: 'publish' | 'bind_identity' | 'attach'
  machine_id: string
  execution_public_key: string
  boot_id: string
  display_name: string
  platform: string
  arch: string
  deployment_mode: 'desktop_managed' | 'standalone'
  lease_epoch?: number
  restore_revoked?: boolean
  protocols: DeviceProtocols
}
export interface DeviceChallenge {
  type: 'challenge'
  server_id: string
  owner_user_id: string
  challenge_id: string
  nonce: string
  ttl_ms: number
  server_time: string
  grant_id: string
  registration_version: number
}
export interface DeviceProof { type: 'proof'; challenge_id: string; signature: string }

const uuid = { type: 'string', pattern: DEVICE_UUID_PATTERN.replaceAll('a-fA-F', 'a-f') } as const
const integer = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } as const
const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength, pattern: '^[^\\u0000-\\u001f\\u007f\\ud800-\\udfff]+$' })
const encoded32 = { type: 'string', pattern: '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$' } as const
const encoded64 = { type: 'string', pattern: '^[A-Za-z0-9_-]{85}[AQgw]$' } as const
const protocolVersions = { type: 'array', minItems: 1, maxItems: DEVICE_PROTOCOL_VERSIONS_MAX, uniqueItems: true, items: { type: 'integer', minimum: 1, maximum: DEVICE_PROTOCOL_VERSION_MAX } } as const
export const DEVICE_HELLO_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    type: { const: 'hello' }, tunnel_version: { const: 1 }, channel_kind: { enum: ['control', 'data'] }, intent: { enum: ['publish', 'bind_identity', 'attach'] },
    machine_id: uuid, execution_public_key: encoded32, boot_id: uuid, display_name: text(128), platform: text(32), arch: text(32), deployment_mode: { enum: ['desktop_managed', 'standalone'] },
    lease_epoch: integer, restore_revoked: { type: 'boolean' },
    protocols: { type: 'object', additionalProperties: false, properties: { acp: protocolVersions, runtime_api: protocolVersions }, required: ['acp', 'runtime_api'] },
  },
  required: ['type', 'tunnel_version', 'channel_kind', 'intent', 'machine_id', 'execution_public_key', 'boot_id', 'display_name', 'platform', 'arch', 'deployment_mode', 'protocols'],
  allOf: [
    { if: { properties: { channel_kind: { const: 'control' } } }, then: { properties: { intent: { enum: ['publish', 'bind_identity'] }, lease_epoch: { const: 0 } } }, else: { properties: { intent: { const: 'attach' }, lease_epoch: { type: 'integer', minimum: 1 }, restore_revoked: { const: false } }, required: ['lease_epoch'] } },
    { if: { properties: { intent: { const: 'bind_identity' } } }, then: { properties: { restore_revoked: { const: false } } } },
  ],
} as const
export const DEVICE_CHALLENGE_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: { type: { const: 'challenge' }, server_id: uuid, owner_user_id: uuid, challenge_id: uuid, nonce: encoded32, ttl_ms: { type: 'integer', minimum: 1, maximum: DEVICE_CHALLENGE_TTL_MS }, server_time: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,9})?Z$' }, grant_id: uuid, registration_version: integer },
  required: ['type', 'server_id', 'owner_user_id', 'challenge_id', 'nonce', 'ttl_ms', 'server_time', 'grant_id', 'registration_version'],
} as const
export const DEVICE_PROOF_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: { type: { const: 'proof' }, challenge_id: uuid, signature: encoded64 },
  required: ['type', 'challenge_id', 'signature'],
} as const

function invalid(): never { throw new Error(ErrorCode.invalidTunnelMessage) }
function object(value: unknown, fields: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid()
  const row = value as Record<string, unknown>
  if (Object.keys(row).some(key => !fields.includes(key) && !optional.includes(key)) || fields.some(key => !Object.hasOwn(row, key))) return invalid()
  return row
}
const id = (v: unknown): v is string => typeof v === 'string' && new RegExp(uuid.pattern).test(v)
const bounded = (v: unknown, n: number): v is string => typeof v === 'string' && !!v && v.length <= n * 2 && [...v].length <= n && !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(v)
const safeInteger = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const encoded = (v: unknown, n: 32 | 64): v is string => typeof v === 'string' && new RegExp(n === 32 ? encoded32.pattern : encoded64.pattern).test(v)

function parseVersions(value: unknown): number[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > DEVICE_PROTOCOL_VERSIONS_MAX) return invalid()
  if (value.some((version: unknown, i) => !safeInteger(version) || version < 1 || version > DEVICE_PROTOCOL_VERSION_MAX || i > 0 && value[i - 1] >= version)) return invalid()
  return [...value] as number[]
}

export function parseDeviceHello(value: unknown): DeviceHello {
  const r = object(value, DEVICE_HELLO_SCHEMA.required, ['lease_epoch', 'restore_revoked'])
  const declared = object(r.protocols, ['acp', 'runtime_api'])
  const protocols = { acp: parseVersions(declared.acp), runtime_api: parseVersions(declared.runtime_api) }
  if (r.type !== 'hello' || r.tunnel_version !== 1 || !id(r.machine_id) || !id(r.boot_id) || !encoded(r.execution_public_key, 32) || !bounded(r.display_name, 128) || !bounded(r.platform, 32) || !bounded(r.arch, 32)) return invalid()
  if (r.deployment_mode !== 'desktop_managed' && r.deployment_mode !== 'standalone') return invalid()
  if ('lease_epoch' in r && !safeInteger(r.lease_epoch)) return invalid()
  if ('restore_revoked' in r && typeof r.restore_revoked !== 'boolean') return invalid()
  if (r.channel_kind === 'control') {
    if ((r.intent !== 'publish' && r.intent !== 'bind_identity') || (r.lease_epoch ?? 0) !== 0 || (r.intent === 'bind_identity' && r.restore_revoked === true)) return invalid()
  } else if (r.channel_kind !== 'data' || r.intent !== 'attach' || !safeInteger(r.lease_epoch) || r.lease_epoch === 0 || r.restore_revoked === true) return invalid()
  return { ...r, protocols } as unknown as DeviceHello
}
export function parseDeviceChallenge(value: unknown): DeviceChallenge {
  const r = object(value, DEVICE_CHALLENGE_SCHEMA.required)
  if (r.type !== 'challenge' || !id(r.server_id) || !id(r.owner_user_id) || !id(r.challenge_id) || !id(r.grant_id) || !encoded(r.nonce, 32) || !safeInteger(r.ttl_ms) || r.ttl_ms === 0 || r.ttl_ms > DEVICE_CHALLENGE_TTL_MS || !safeInteger(r.registration_version)) return invalid()
  if (typeof r.server_time !== 'string' || !new RegExp(DEVICE_CHALLENGE_SCHEMA.properties.server_time.pattern).test(r.server_time) || !Number.isFinite(Date.parse(r.server_time))) return invalid()
  if (new Date(r.server_time).toISOString().slice(0, 19) !== r.server_time.slice(0, 19)) return invalid()
  return { ...r } as unknown as DeviceChallenge
}
export function parseDeviceProof(value: unknown): DeviceProof {
  const r = object(value, DEVICE_PROOF_SCHEMA.required)
  if (r.type !== 'proof' || !id(r.challenge_id) || !encoded(r.signature, 64)) return invalid()
  return { ...r } as unknown as DeviceProof
}

/** 固定数组顺序并使用 Go JSON 字符串转义；不得对未校验的挑战进行盲签。 */
export function deviceProofInput(hello: DeviceHello, challenge: DeviceChallenge): Uint8Array {
  const h = parseDeviceHello(hello), c = parseDeviceChallenge(challenge)
  const json = JSON.stringify([DEVICE_PROOF_PURPOSE,
    [h.tunnel_version, h.channel_kind, h.intent, h.machine_id, h.execution_public_key, h.boot_id, h.display_name, h.platform, h.arch, h.deployment_mode, h.lease_epoch ?? 0, h.restore_revoked ?? false, h.protocols.acp, h.protocols.runtime_api],
    [c.server_id, c.owner_user_id, c.challenge_id, c.nonce, c.ttl_ms, c.server_time, c.grant_id, c.registration_version],
  ]).replace(/[<>&\u2028\u2029]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'))
  return new TextEncoder().encode(json)
}
