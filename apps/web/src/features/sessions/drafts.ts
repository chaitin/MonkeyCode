/**
 * [INPUT]: 依赖宿主附件引用、运行时草稿快照和注入的写入口。
 * [OUTPUT]: 保存与恢复会话草稿、附件引用和队列编辑前的输入。
 * [POS]: 输入框草稿缓存；新附件保留宿主源引用，旧附件保留执行设备文件身份。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { FileAttachment } from '@monkeyai/host-bridge'
import type { ComposerDraft, DraftBook, DraftTarget, QueuedAttachment } from '@monkeyai/protocol'

// 输入框草稿：内存里的 Map 只是缓存，权威在运行时——它按 profile 存到 drafts.json，
// 所以关掉应用、切账号、去登录页再回来，没发出去的字都还在。打字时按防抖写回，
// 断连前由 sessions store 调 flushDrafts 把最后一次改动送出去。

type DraftContent = { text: string; files: FileAttachment[] }
export type Draft = DraftContent & {
  /** 编辑借用主输入框；原草稿随本会话保留，保存或取消后恢复。 */
  editing?: { id: string; editId?: string; original: DraftContent; attachments: QueuedAttachment[] }
}

const drafts = new Map<string, Draft>()

// 键的格式定在这里：`<账号>:s:<会话>` 和 `<账号>:n:<项目>`。账号与会话 ID 不含冒号，
// 项目 ID 放最后一段，含冒号也能原样还原。
// 没有账号时用 `-` 占位：这时候页面上也不会有会话，草稿只会停在内存里。
export const sessionDraftKey = (accountId: string | undefined, sessionId: string): string => `${accountId || '-'}:s:${sessionId}`
export const newSessionDraftKey = (accountId: string | undefined, projectId?: string): string => `${accountId || '-'}:n:${projectId || 'general'}`

function targetOf(key: string): DraftTarget | null {
  const [, kind, ...rest] = key.split(':')
  const id = rest.join(':')
  if (!id) return null
  return kind === 's' ? { sessionId: id } : kind === 'n' ? { newSession: id } : null
}

/** 落盘的是"还没发出去的内容"：正在编辑待发送消息时，存的是被它顶下去的原草稿 */
function persistable(draft: Draft | undefined): ComposerDraft | null {
  const content = draft?.editing?.original ?? draft
  if (!content || (!content.text && content.files.length === 0)) return null
  return { text: content.text, files: content.files }
}

const WRITE_DELAY_MS = 400
let write: ((target: DraftTarget, draft: ComposerDraft | null) => void) | null = null
const unsaved = new Set<string>()
let timer: ReturnType<typeof setTimeout> | undefined

/** sessions store 连上运行时后装上写入口，断开时传 null */
export function setDraftWriter(writer: typeof write): void {
  write = writer
}

/** 用运行时存着的草稿填充缓存；不标记待写，免得刚读回来又写一遍 */
export function hydrateDrafts(accountId: string, book: DraftBook): void {
  for (const [id, draft] of Object.entries(book.sessions ?? {})) drafts.set(sessionDraftKey(accountId, id), { text: draft.text, files: draft.files })
  for (const [id, draft] of Object.entries(book.newSessions ?? {})) drafts.set(newSessionDraftKey(accountId, id), { text: draft.text, files: draft.files })
}

/** 立刻把待写的草稿发出去。断开连接、切账号之前必须调一次，否则最后几个字只留在内存里 */
export function flushDrafts(): void {
  if (timer !== undefined) {
    clearTimeout(timer)
    timer = undefined
  }
  if (write) for (const key of unsaved) {
    const target = targetOf(key)
    if (target) write(target, persistable(drafts.get(key)))
  }
  unsaved.clear()
}

function scheduleWrite(key: string): void {
  unsaved.add(key)
  if (timer === undefined) timer = setTimeout(() => { timer = undefined; flushDrafts() }, WRITE_DELAY_MS)
}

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
  scheduleWrite(key)
}

/** 会话删除后丢掉它的草稿；运行时那边跟着会话一起删，这里只清缓存和待写 */
export function forgetSessionDrafts(sessionId: string): void {
  for (const key of [...drafts.keys()]) if (key.endsWith(':s:' + sessionId)) drafts.delete(key)
  for (const key of [...unsaved]) if (key.endsWith(':s:' + sessionId)) unsaved.delete(key)
}

/** 只清内存缓存（账号切换时不能把上一个账号的文字留着）；盘上的草稿不动，切回来还能读回来 */
export function clearDrafts(): void {
  drafts.clear()
  unsaved.clear()
}
