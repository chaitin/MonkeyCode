import type { FileAttachment } from '@monkeyai/host-bridge'

// 输入框草稿：按 draftKey（含账号与会话）暂存在内存，切换会话时保留，
// 账号切换或删除时由 sessions store 的 reset 清空，不让上一个账号的文字留在内存里。

export type Draft = { text: string; files: FileAttachment[] }

const drafts = new Map<string, Draft>()

export const emptyDraft = (): Draft => ({ text: '', files: [] })

export function getDraft(key: string): Draft {
  return drafts.get(key) ?? emptyDraft()
}

/** 只查看，不创建空草稿 */
export function peekDraft(key: string): Draft | undefined {
  return drafts.get(key)
}

export function saveDraft(key: string, draft: Draft): void {
  if (draft.text || draft.files.length) drafts.set(key, draft)
  else drafts.delete(key)
}

/** 清空草稿；给前缀时只清以它开头的键 */
export function clearDrafts(prefix?: string): void {
  if (prefix === undefined) {
    drafts.clear()
    return
  }
  for (const key of [...drafts.keys()]) if (key.startsWith(prefix)) drafts.delete(key)
}
