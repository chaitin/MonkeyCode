import type { CompactionPart } from '@monkeyai/protocol'

/**
 * 引擎 compaction 事件的展示投影。引擎在每轮前和手动 session/compact 时发它：
 * kind 为 manual / auto / partial / context_overflow / local_fallback 等，成功时带 tokens_saved、before_tokens、after_tokens；
 * 手动压缩低于目标水位时 status 为 skipped，不改历史。微压缩只替换旧工具输出，不当作一次上下文压缩展示。
 */
const MICRO_KINDS = new Set(['micro', 'tool_result_summary'])

const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined)

export interface CompactionOutcome {
  skipped: boolean
  tokensSaved?: number
}

/** 手动压缩的结果摘要；微压缩不算 */
export function compactionOutcome(data: Record<string, unknown>): CompactionOutcome | null {
  if (MICRO_KINDS.has(String(data.kind ?? ''))) return null
  const tokensSaved = count(data.tokens_saved)
  return { skipped: data.status === 'skipped', ...(tokensSaved !== undefined ? { tokensSaved } : {}) }
}

/** 进入消息流的压缩记录；跳过和微压缩不产生记录 */
export function compactionPart(data: Record<string, unknown>): CompactionPart | null {
  const outcome = compactionOutcome(data)
  if (!outcome || outcome.skipped) return null
  const before = count(data.before_tokens)
  const after = count(data.after_tokens)
  return {
    type: 'compaction',
    kind: String(data.kind ?? 'auto'),
    ...(outcome.tokensSaved !== undefined ? { tokensSaved: outcome.tokensSaved } : {}),
    ...(before !== undefined ? { beforeTokens: before } : {}),
    ...(after !== undefined ? { afterTokens: after } : {}),
  }
}
