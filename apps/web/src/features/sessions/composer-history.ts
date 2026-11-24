/**
 * [INPUT]: 依赖草稿契约和页面提供的输入历史，条目按由新到旧排列。
 * [OUTPUT]: 提供 ComposerHistory 与 recallHistory，计算上一条、下一条和浏览前草稿。
 * [POS]: 带引用的草稿不进入历史召回；输入历史的纯转换层；首次召回固定列表，正文或附件改动后由输入框丢弃浏览状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Draft } from './drafts'

type HistoryEntry = Pick<Draft, 'text' | 'files'>

export interface ComposerHistory {
  entries: readonly HistoryEntry[]
  index: number
  original: Draft
  preview: Draft
}

/** 只有空草稿可以进入浏览；往更新方向越过首条时恢复进入前的草稿。 */
export function recallHistory(draft: Draft, history: ComposerHistory | null, entries: readonly HistoryEntry[] | undefined, direction: 'older' | 'newer'): { draft: Draft; history: ComposerHistory | null } | null {
  if (draft.editing || history && history.preview !== draft) return null
  if (!history && (direction === 'newer' || draft.text || draft.files.length || draft.fileSelections?.length || draft.quote)) return null
  const current = history ?? { entries: (entries ?? []).filter(entry => entry.text || entry.files.length), index: -1, original: draft, preview: draft }
  if (!current.entries.length) return null
  const index = direction === 'older' ? Math.min(current.index + 1, current.entries.length - 1) : current.index - 1
  if (index < 0) return { draft: current.original, history: null }
  const entry = current.entries[index]!
  const preview = { text: entry.text, files: [...entry.files] }
  return { draft: preview, history: { ...current, index, preview } }
}
