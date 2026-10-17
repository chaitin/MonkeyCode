/**
 * [INPUT]: 依赖完整设备身份与 JSON-RPC 错误格式。
 * [OUTPUT]: 提供持久操作状态、查询结果和能力协商类型。
 * [POS]: 控制端恢复执行设备操作的契约；未知结果不表示可以重放。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DeviceIdentity } from './devices'

export type OperationState = 'accepted' | 'running' | 'completed' | 'failed' | 'outcome_unknown'

/** 点击时捕获的取消目标；准备标识与执行标识不可互换或同时指定。 */
export type CancellationTarget = { executionId: string; preparationId?: never } | { preparationId: string; executionId?: never }

export interface OperationSupport {
  version: 1
  methods: string[]
  /** queue 方法只对列出的动作支持持久操作。 */
  queueActions?: ('add' | 'sendNow')[]
}

/** 入队或提交已完成；模型执行进度仍从当前会话与队列读取。 */
export interface QueueOperationReceipt {
  sessionId: string
  clientMessageId: string
  action: 'add' | 'sendNow'
}

export interface InteractionAnswerRequest {
  sessionId: string
  requestId: string
  interactionVersion: string
  answerId: string
  response: Record<string, unknown>
}

export interface InteractionAnswerReceipt extends Pick<InteractionAnswerRequest, 'sessionId' | 'requestId' | 'interactionVersion' | 'answerId'> {
  state: 'resolved'
}

export interface OperationRecord<T = unknown> {
  version: 1
  operationId: string
  method: string
  target: DeviceIdentity
  /** runtime 按解码后的参数计算，不以客户端自报摘要作为去重依据。 */
  requestDigest: string
  state: OperationState
  sessionId?: string
  clientMessageId?: string
  acceptedAt: string
  updatedAt: string
  result?: T
  error?: { code: number; message: string; data?: unknown }
}
