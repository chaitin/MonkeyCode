/**
 * [INPUT]: 依赖设备 UUID、名称校验、积分定点换算和服务端全局单价。兼容旧宿主目录显式关闭计费。
 * [OUTPUT]: 提供云电脑查询、幂等变更、回执类型与状态判断；包含全局规格、授权宿主、预付计费及停机更新。
 * [POS]: 账号控制面契约；环境 ID 不替代 machine_id，202 不代表设备可连接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DEVICE_UUID_PATTERN } from './devices.ts'
import { creditUnits, isCreditAmount } from './billing.ts'
import { isDeviceAlias } from './device-directory.ts'

export interface EnvironmentScope { serverUrl: string; userId: string }
export type EnvironmentAction = 'create' | 'start' | 'stop' | 'delete' | 'upgrade'
export type EnvironmentDesired = 'running' | 'stopped' | 'deleted'
export type EnvironmentPhase = 'pending' | 'preparing' | 'starting' | 'running' | 'stopping' | 'stopped' | 'deleting' | 'deleted' | 'failed'
export interface EnvironmentResources { cpu_millis: number; memory_bytes: number }
export interface EnvironmentSpecification extends EnvironmentResources { id: string; version: number }
export interface EnvironmentCatalog { revision: number; items: EnvironmentSpecification[] }
export interface EnvironmentHost {
  id: string
  name: string
  architecture: string
  available: boolean
  reason?: string
  billing: { enabled?: boolean; cpu_credits_per_core_hour: string; memory_credits_per_gib_hour: string }
}
/** 按服务端整小时算法估价，先合计 CPU 与内存，再四舍五入到百万分之一积分。 */
export function environmentHourlyEstimate(spec: EnvironmentSpecification, pricing: EnvironmentHost['billing']): string | null {
  if (pricing.enabled === false || !isCreditAmount(pricing.cpu_credits_per_core_hour) || !isCreditAmount(pricing.memory_credits_per_gib_hour)) return null
  const gib = 1024n ** 3n
  const denominator = 1000n * gib
  const cpu = creditUnits(pricing.cpu_credits_per_core_hour) * BigInt(spec.cpu_millis) * gib
  const memory = creditUnits(pricing.memory_credits_per_gib_hour) * BigInt(spec.memory_bytes) * 1000n
  const micros = (cpu + memory + denominator / 2n) / denominator
  const fraction = (micros % 1000000n).toString().padStart(6, '0').replace(/0+$/, '')
  return (micros / 1000000n).toString() + (fraction ? '.' + fraction : '')
}
export interface EnvironmentRuntime {
  current_version: string
  latest_version: string
  update_available: boolean
  can_update: boolean
  reason?: string
  operation?: EnvironmentOperation
}
export interface EnvironmentBilling {
  enabled?: boolean
  state: 'free' | 'disabled' | 'waiting' | 'running' | 'stopped' | 'unknown'
  hourly_credits: string
  settled_credits: string
  prepaid_until?: string
  stop_reason?: string
  budget?: { balance: string; low_balance: boolean }
}
export interface EnvironmentSelection { specification_id: string; specification_version: number; host_id?: string }
export interface CloudEnvironment {
  id: string
  user_id: string
  name: string
  machine_id: string | null
  generation: number
  observed_generation: number
  desired: EnvironmentDesired
  phase: EnvironmentPhase
  stale: boolean
  runtime_ready: boolean
  connectable: boolean
  storage_retained: boolean
  workload_verified: boolean
  reason: string
  usage?: { at: string; cpu_cores?: number; memory_bytes?: number }
  usage_stale?: boolean
  billing?: EnvironmentBilling
  runtime_version?: string
  spec: { resource: EnvironmentResources }
}
export interface EnvironmentOperation {
  kind?: string
  target_version?: string
  id: string
  environment_id: string
  generation: number
  desired: EnvironmentDesired
  status: 'pending' | 'succeeded' | 'failed' | 'superseded'
  reason: string
  created_at: string
  finished_at: string | null
}
export interface EnvironmentPage<T> { items: T[]; page: number; page_size: number }
export interface EnvironmentReceipt { environment: CloudEnvironment; operation: EnvironmentOperation }
export interface EnvironmentIssue { code: string; uncertain: boolean }
export type EnvironmentResult<T> = { data: T; error?: never } | { data: null; error: EnvironmentIssue }
export type EnvironmentMutation =
  | ({ action: 'create'; name: string; request_key: string } & Partial<EnvironmentSelection>)
  | { action: 'upgrade'; id: string; generation: number; version: string; request_key: string }
  | { action: 'start' | 'stop' | 'delete'; id: string; generation: number; request_key: string }

export const ENVIRONMENT_PAGE_SIZE = 20
export const ENVIRONMENT_POLL_MS = 3_000
export const ENVIRONMENT_MAX_BACKOFF_MS = 30_000
export const ENVIRONMENT_REQUEST_KEY = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/
const environmentUUID = new RegExp(DEVICE_UUID_PATTERN)
export function isEnvironmentName(value: unknown): value is string {
  return isDeviceAlias(value) && value.trim() === value
}
export function isEnvironmentMutation(value: unknown): value is EnvironmentMutation {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  if (typeof v.request_key !== 'string' || !ENVIRONMENT_REQUEST_KEY.test(v.request_key)) return false
  if (v.action === 'create') {
    if (!isEnvironmentName(v.name)) return false
    // 旧版恢复记录只保存名称和请求键，须原样重发。
    if (v.specification_id === undefined && v.specification_version === undefined) return v.host_id === undefined
    return typeof v.specification_id === 'string' && environmentUUID.test(v.specification_id)
      && Number.isSafeInteger(v.specification_version) && Number(v.specification_version) > 0
      && (v.host_id === undefined || (typeof v.host_id === 'string' && environmentUUID.test(v.host_id)))
  }
  if (v.action === 'upgrade' && (typeof v.version !== 'string' || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(v.version))) return false
  return ['start', 'stop', 'delete', 'upgrade'].includes(v.action as string)
    && typeof v.id === 'string' && environmentUUID.test(v.id)
    && Number.isSafeInteger(v.generation) && (v.generation as number) > 0
}
export function environmentConnectable(e: CloudEnvironment): boolean {
  return e.connectable && e.runtime_ready && !e.stale && !!e.machine_id
    && e.desired === 'running' && e.phase === 'running' && e.observed_generation === e.generation
}
export function environmentCanStart(e: CloudEnvironment): boolean {
  return e.desired === 'stopped' && e.phase === 'stopped' && e.observed_generation === e.generation
}
export function environmentState(e: CloudEnvironment): EnvironmentPhase | 'offline' | 'connecting' {
  if (e.observed_generation !== e.generation) return e.desired === 'deleted' ? 'deleting' : e.desired === 'stopped' ? 'stopping' : 'preparing'
  if (e.phase === 'deleted' || e.phase === 'stopped' || e.phase === 'failed') return e.phase
  if (e.stale) return 'offline'
  if (e.phase === 'running' && !environmentConnectable(e)) return 'connecting'
  return e.phase
}
