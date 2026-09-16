import type { FileAttachment } from '@monkeyai/host-bridge'
import type { QueuedAttachment } from '@monkeyai/protocol'

// 输入框草稿：按 draftKey（含账号与会话）暂存在内存，切换会话时保留，
// 账号切换或删除时由 sessions store 的 reset 清空，不让上一个账号的文字留在内存里。

type DraftContent = { text: string; files: FileAttachment[] }
export type Draft = DraftContent & {
  /** 编辑借用主输入框；原草稿随本会话保留，保存或取消后恢复。 */
  editing?: { id: string; editId?: string; original: DraftContent; attachments: QueuedAttachment[] }
}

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
  if (draft.text || draft.files.length || draft.editing) drafts.set(key, draft)
  else drafts.delete(key)
}

/** 会话删除后丢掉它的草稿；键是 `<账号>:<会话>`，按后缀匹配 */
export function forgetSessionDrafts(sessionId: string): void {
  for (const key of [...drafts.keys()]) if (key.endsWith(':' + sessionId)) drafts.delete(key)
}

/** 清空草稿；给前缀时只清以它开头的键 */
export function clearDrafts(prefix?: string): void {
  if (prefix === undefined) {
    drafts.clear()
    return
  }
  for (const key of [...drafts.keys()]) if (key.startsWith(prefix)) drafts.delete(key)
}
