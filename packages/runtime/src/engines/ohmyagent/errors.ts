import type { ErrorPart } from '@monkeyai/protocol'

/**
 * 引擎报错原文 → 原因码。引擎把 Go 的 error 字符串原样发出来（context canceled、
 * API error 401 (Unauthorized): {...} 之类），直接摆到界面上等于给用户看内部实现。
 * 这里只认已知形态，认不出就原样透传——宁可显示原文，也不要猜错成别的意思。
 *
 * 实时翻译（engine-events）和历史投影（session-projector）必须共用这一个函数，
 * 否则同一条错误在实时和刷新之后显示得不一样。
 */

const PATTERNS: [RegExp, string][] = [
  // 用户点了停止，或会话被销毁：ctx 被取消。不是故障
  [/(^|[:\s])context canceled$/, 'engine_cancelled'],
  [/context deadline exceeded/, 'engine_timeout'],
  // 引擎自己没能给出结果：transport 的兜底合成
  [/^agent loop exited without a result$/, 'engine_no_result'],
  [/^internal error: /, 'engine_internal'],
  [/^Session is busy processing a previous message$/, 'session_running'],
  [/^Session not found: /, 'session_missing'],
  // 上下文塞不下：引擎和各家上游的说法都不一样，统一成一个码
  [/latest user message exceeds the model input budget/, 'context_overflow'],
  [/context_length_exceeded|prompt_too_long|prompt is too long|input is too long/, 'context_overflow'],
]

/** 上游 HTTP 状态 → 原因码；retry.go 的 APIError 形如 `API error 401 (Unauthorized): {json}` */
function upstream(text: string): string | null {
  const match = text.match(/^API error (\d{3})\b/)
  if (!match) return null
  const status = Number(match[1])
  if (status === 401 || status === 403) return 'upstream_unauthorized'
  if (status === 429) return 'upstream_rate_limited'
  if (status >= 500) return 'upstream_unavailable'
  return null
}

/** 认不出的原文原样返回，调用方据此决定是否还要展示细节 */
export function engineErrorReason(text: unknown): string {
  const value = typeof text === 'string' ? text.trim() : ''
  if (!value) return ''
  for (const [pattern, reason] of PATTERNS) if (pattern.test(value)) return reason
  return upstream(value) ?? value
}

/** 进入消息流的错误记录；没有正文就不记 */
export function errorPart(text: unknown): ErrorPart | null {
  const reason = engineErrorReason(text)
  return reason ? { type: 'error', reason } : null
}
