/**
 * [INPUT]: 依赖严格事务记录数据库、同会话引用校验和窗口隔离的作用域。
 * [OUTPUT]: 发送前持久保存全部独立引用快照和输入，成功后移除；失败与重启仅提供恢复素材。
 * [POS]: 引用恢复记录边界，不提交消息，不修改当前草稿。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { isMessageQuotes, messageQuotes, type ComposerDraft } from '@monkeyai/protocol'
import { RecordDatabase } from '@/services/acp/record-database'

export const QUOTE_RECOVERY_STORAGE_ERROR = 'quote_recovery_storage_unavailable'
type QuoteDraft = ComposerDraft
export interface QuoteRecoveryEntry {
  version: 1
  key: string
  scope: string
  id: string
  createdAt: number
  draft: QuoteDraft
}

function validDraft(value: unknown, sessionId: string): value is QuoteDraft {
  const draft = value as ComposerDraft | undefined
  return Boolean(draft && typeof draft.text === 'string' && Array.isArray(draft.files)
    && draft.files.every(file => file && typeof file.name === 'string' && typeof file.uri === 'string')
    && !(draft.quote !== undefined && draft.quotes !== undefined)
    && isMessageQuotes(messageQuotes(draft)) && messageQuotes(draft).length > 0
    && messageQuotes(draft).every(quote => quote.sessionId === sessionId))
}

export class QuoteRecoveryRecords {
  constructor(
    private readonly scope: string,
    private readonly sessionId: string,
    private readonly database: Pick<RecordDatabase, 'list' | 'put' | 'remove'> = new RecordDatabase('monkeyai-quote-recovery', 'drafts', QUOTE_RECOVERY_STORAGE_ERROR),
  ) {}

  async list(): Promise<QuoteRecoveryEntry[]> {
    const entries = (await this.database.list()).filter((value): value is QuoteRecoveryEntry =>
      Boolean(value && typeof value === 'object' && 'scope' in value && value.scope === this.scope))
    for (const entry of entries) {
      if (entry.version !== 1 || typeof entry.id !== 'string' || !entry.id
        || entry.key !== JSON.stringify([this.scope, entry.id]) || !Number.isFinite(entry.createdAt)
        || !validDraft(entry.draft, this.sessionId)) throw new Error(QUOTE_RECOVERY_STORAGE_ERROR)
    }
    return entries.sort((a, b) => a.createdAt - b.createdAt)
  }

  async prepare(draft: ComposerDraft): Promise<QuoteRecoveryEntry> {
    if (!validDraft(draft, this.sessionId)) throw new Error(QUOTE_RECOVERY_STORAGE_ERROR)
    const id = crypto.randomUUID()
    const entry: QuoteRecoveryEntry = {
      version: 1, key: JSON.stringify([this.scope, id]), scope: this.scope, id, createdAt: Date.now(),
      draft: JSON.parse(JSON.stringify(draft)) as QuoteDraft,
    }
    await this.database.put(entry)
    return entry
  }

  async remove(entry: QuoteRecoveryEntry): Promise<void> {
    if (entry.scope !== this.scope || entry.key !== JSON.stringify([this.scope, entry.id])) throw new Error(QUOTE_RECOVERY_STORAGE_ERROR)
    await this.database.remove(entry.key)
  }
}
