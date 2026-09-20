/**
 * 引擎工具摘要事件的展示投影。引擎在 stdio 模式下无条件生成它们，每条都是一次额外的模型调用：
 * tool_use_summary 在一批工具全部完成后发一次，是不可变的批次标签；
 * tool_progress_summary 是执行途中的可覆盖快照（首个工具启动、每完成 5 个、每 2 分钟、批次收尾各一次）。
 * 两者都只供展示：引擎不写进会话历史，也不进模型上下文。
 */

const ids = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && Boolean(id)) : []

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

export interface ToolUseSummary {
  /** 该批工具的展示小结 */
  summary: string
  toolCallIds: string[]
}

export interface ToolProgressSummary {
  summary: string
  sequence: number
}

/** 一批工具完成后的小结；没有正文或没有工具就不展示 */
export function toolUseSummary(data: Record<string, unknown>): ToolUseSummary | null {
  const summary = text(data.summary)
  const toolCallIds = ids(data.tool_call_ids)
  if (!summary || !toolCallIds.length) return null
  return { summary, toolCallIds }
}

/**
 * 进行中的进度快照；sequence 只在单轮内单调，跨轮从头计数，界面按它判断新旧。
 * 事件里还带 completed/active 的工具 ID 与 trigger，界面用不上就不往下传。
 */
export function toolProgressSummary(data: Record<string, unknown>): ToolProgressSummary | null {
  const summary = text(data.summary)
  if (!summary) return null
  const sequence = Number(data.sequence)
  return { summary, sequence: Number.isFinite(sequence) && sequence >= 0 ? sequence : 0 }
}
