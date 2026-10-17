/**
 * [INPUT]: 依赖共享错误码与设备协议 UUID 格式。
 * [OUTPUT]: 定义交互投递、正文和答案预算，校验版本及投递身份。
 * [POS]: 审批数据通道的契约；引用仅定位正文，不表示已回答。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ErrorCode } from './errors.ts'
import { DEVICE_UUID_PATTERN } from './devices.ts'

/** 与 Go store.InteractionAnswerMaxBytes 一致；为持久记录元数据保留空间。 */
export const INTERACTION_ANSWER_MAX_BYTES = 64 * 1024
export function assertInteractionAnswerSize(response: unknown): void {
  // 按 Go encoding/json 的 HTML 与行分隔符转义计算，避免富文本落盘时膨胀。
  const encoded = JSON.stringify(response)?.replace(/[<>&\u2028\u2029]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'))
  if (encoded !== undefined && new TextEncoder().encode(encoded).byteLength > INTERACTION_ANSWER_MAX_BYTES) throw new Error(ErrorCode.interactionAnswerTooLarge)
}

export interface InteractionReference { sessionId: string; requestId: string; interactionVersion: string; deliveryId: string; kind: 'permission' | 'question' }
export interface InteractionBody extends InteractionReference { params: Record<string, unknown> }
const uuid = new RegExp(DEVICE_UUID_PATTERN)
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
export function parseInteractionReference(value: unknown): InteractionReference {
  if (!object(value) || typeof value.sessionId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value.sessionId) || typeof value.requestId !== 'string' || !value.requestId || value.requestId.length > 512 || typeof value.interactionVersion !== 'string' || !uuid.test(value.interactionVersion) || typeof value.deliveryId !== 'string' || !uuid.test(value.deliveryId) || value.kind !== 'permission' && value.kind !== 'question') throw new Error(ErrorCode.interactionReadFailed)
  return { sessionId: value.sessionId, requestId: value.requestId, interactionVersion: value.interactionVersion, deliveryId: value.deliveryId, kind: value.kind }
}
export function checkedInteractionBody(reference: InteractionReference, value: unknown): InteractionBody {
  const received = parseInteractionReference(value)
  if (Object.keys(reference).some(key => reference[key as keyof InteractionReference] !== received[key as keyof InteractionReference]) || !object(value) || !object(value.params)) throw new Error(ErrorCode.interactionReadFailed)
  const params = value.params, meta = params._meta
  if (params.sessionId !== reference.sessionId || !object(meta) || meta.requestId !== reference.requestId || meta.interactionVersion !== reference.interactionVersion || meta.answerMethod !== '_monkeyai/session/interaction/answer') throw new Error(ErrorCode.interactionReadFailed)
  if (reference.kind === 'permission') {
    if (!object(params.toolCall) || typeof params.toolCall.toolCallId !== 'string' || !Array.isArray(params.options) || !params.options.every(option => object(option) && typeof option.optionId === 'string' && typeof option.name === 'string' && typeof option.kind === 'string' && ['allow_once', 'allow_always', 'reject_once', 'reject_always'].includes(option.kind))) throw new Error(ErrorCode.interactionReadFailed)
  } else if (params.requestId !== reference.requestId || !Array.isArray(params.questions) || !params.questions.every(question => object(question) && typeof question.question === 'string' && typeof question.header === 'string' && Array.isArray(question.options) && question.options.every(option => object(option) && typeof option.label === 'string'))) throw new Error(ErrorCode.interactionReadFailed)
  return { ...received, params }
}
