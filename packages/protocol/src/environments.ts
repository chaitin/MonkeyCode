/**
 * [INPUT]: 依赖设备 UUID、名称校验和服务端云环境 API 契约。
 * [OUTPUT]: 提供云电脑查询、幂等变更、回执类型与状态判断；生命周期以目标、阶段和观察代次为准，不包含仅见于开发稿的计算预留字段。
 * [POS]: 账号控制面契约；环境 ID 不替代 machine_id，202 不代表设备可连接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DEVICE_UUID_PATTERN } from './devices.ts'
import { isDeviceAlias } from './device-directory.ts'

export interface EnvironmentScope { serverUrl: string; userId: string }
export type EnvironmentAction = 'create' | 'start' | 'stop' | 'delete'
export type EnvironmentDesired = 'running' | 'stopped' | 'deleted'
export type EnvironmentPhase = 'pending' | 'preparing' | 'starting' | 'running' | 'stopping' | 'stopped' | 'deleting' | 'deleted' | 'failed'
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
  spec: { resource: { cpu_millis: number; memory_bytes: number } }
}
export interface EnvironmentOperation {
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
  | { action: 'create'; name: string; request_key: string }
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
  if (v.action === 'create') return isEnvironmentName(v.name)
  return ['start', 'stop', 'delete'].includes(v.action as string)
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
