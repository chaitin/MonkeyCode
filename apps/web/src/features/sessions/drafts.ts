/**
 * [INPUT]: 依赖宿主附件引用、运行时草稿快照和注入的写入口。
 * [OUTPUT]: 保存与恢复会话草稿并提供只读订阅，使原文引用标记跟随追加与移除；保存单段/多段消息引用快照、附件引用和队列编辑前的输入；异步确认后清理待写，失败重试，旧端拒写时等待重连。
 * 编辑排队正文时，临时保留发送时的设计偏好后缀。
 * [POS]: 输入框草稿缓存；新附件保留宿主源引用，旧附件保留执行设备文件身份。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { FileAttachment } from '@monkeyai/host-bridge'
import { messageQuotes, messageQuoteFields, type ComposerDraft, type DraftBook, type DraftTarget, type QueuedAttachment, type MessageQuoteFields } from '@monkeyai/protocol'

// 输入框草稿：内存里的 Map 只是缓存，权威在运行时——它按 profile 存到 drafts.json，
// 所以关掉应用、切账号、去登录页再回来，没发出去的字都还在。打字时按防抖写回，
// 断连前由 sessions store 调 flushDrafts 把最后一次改动送出去。

type DraftContent = { text: string; files: FileAttachment[] } & MessageQuoteFields & Pick<ComposerDraft, 'fileSelections'>
export type Draft = DraftContent & {
  /** 编辑借用主输入框；原草稿随本会话保留，保存或取消后恢复。 */
  editing?: { id: string; editId?: string; preferenceSuffix?: string; original: DraftContent; attachments: QueuedAttachment[] } & MessageQuoteFields
}

const drafts = new Map<string, Draft>()
const listeners = new Set<() => void>()

export function subscribeDrafts(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function notifyDrafts(): void { for (const listener of [...listeners]) listener() }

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
  if (!content || (!content.text && content.files.length === 0 && !content.fileSelections?.length && !messageQuotes(content).length)) return null
  return { text: content.text, files: content.files, ...(content.fileSelections?.length ? { fileSelections: content.fileSelections } : {}), ...messageQuoteFields(messageQuotes(content)) }
}

const WRITE_DELAY_MS = 400
let write: ((target: DraftTarget, draft: ComposerDraft | null) => unknown) | null = null
const unsaved = new Map<string, symbol>()
const inFlight = new Map<string, object>()
let timer: ReturnType<typeof setTimeout> | undefined

/** sessions store 连上运行时后装上写入口，断开时传 null */
export function setDraftWriter(writer: typeof write): void {
  if (write !== writer) inFlight.clear()
  write = writer
}

/** 用运行时存着的草稿填充缓存；不标记待写，免得刚读回来又写一遍 */
export function hydrateDrafts(accountId: string, book: DraftBook): void {
  for (const [entries, keyOf] of [[book.sessions, (id: string) => sessionDraftKey(accountId, id)], [book.newSessions, (id: string) => newSessionDraftKey(accountId, id)]] as const) {
    for (const [id, draft] of Object.entries(entries ?? {})) {
      const key = keyOf(id)
      if (!unsaved.has(key)) drafts.set(key, { text: draft.text, files: draft.files, ...(draft.fileSelections?.length ? { fileSelections: draft.fileSelections } : {}), ...messageQuoteFields(messageQuotes(draft)) })
    }
  }
  notifyDrafts()
}

function scheduleFlush(delay: number): void {
  if (timer === undefined) timer = setTimeout(() => { timer = undefined; flushDrafts() }, delay)
}

function flushKey(key: string): void {
  const writer = write, revision = unsaved.get(key)
  if (!writer || !revision || inFlight.has(key)) return
  const target = targetOf(key)
  if (!target) { unsaved.delete(key); return }
  const token = {}
  inFlight.set(key, token)
  const settled = (saved: boolean, retry = false) => {
    // 换连接、删会话或换账号后，旧请求不得确认新一代草稿。
    if (inFlight.get(key) !== token) return
    inFlight.delete(key)
    if (saved && unsaved.get(key) === revision) unsaved.delete(key)
    if (unsaved.has(key) && unsaved.get(key) !== revision) flushKey(key)
    else if (retry && unsaved.has(key)) scheduleFlush(1500)
  }
  try {
    const result = writer(target, persistable(drafts.get(key)))
    if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
      void Promise.resolve(result).then(value => settled(value !== false), () => settled(false, true))
    } else settled(result !== false)
  } catch { settled(false, true) }
}

/** 按会话串行写入；确认失败保留待写，返回 false 时等升级重连再补写。 */
export function flushDrafts(): void {
  if (timer !== undefined) { clearTimeout(timer); timer = undefined }
  for (const key of unsaved.keys()) flushKey(key)
}

function scheduleWrite(key: string): void {
  unsaved.set(key, Symbol())
  scheduleFlush(WRITE_DELAY_MS)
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
  if (draft.text || draft.files.length || draft.fileSelections?.length || messageQuotes(draft).length || draft.editing) drafts.set(key, draft)
  else drafts.delete(key)
  scheduleWrite(key)
  notifyDrafts()
}

/** 会话删除后丢掉它的草稿；运行时那边跟着会话一起删，这里只清缓存和待写 */
export function forgetSessionDrafts(sessionId: string): void {
  for (const key of [...drafts.keys()]) if (key.endsWith(':s:' + sessionId)) drafts.delete(key)
  for (const key of [...unsaved.keys()]) if (key.endsWith(':s:' + sessionId)) { unsaved.delete(key); inFlight.delete(key) }
  notifyDrafts()
}

/** 只清内存缓存（账号切换时不能把上一个账号的文字留着）；盘上的草稿不动，切回来还能读回来 */
export function clearDrafts(): void {
  drafts.clear()
  unsaved.clear()
  inFlight.clear()
  if (timer !== undefined) clearTimeout(timer)
  timer = undefined
  notifyDrafts()
}
