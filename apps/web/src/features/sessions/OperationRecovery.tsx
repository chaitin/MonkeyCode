/**
 * [INPUT]: 依赖操作恢复快照、会话入口、草稿和当前 ACP 连接。
 * [OUTPUT]: 显示设计、消息与资源的待确认提交；存储异常单独说明，重试反馈结果并提供诊断详情。
 * [POS]: 已登录工作台的恢复入口；恢复输入只填写草稿并保留全部独立引用，不覆盖仅含引用的新草稿，用户自行发送。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Alert, AlertDescription } from '@monkeyai/ui/components/alert'
import { Button } from '@monkeyai/ui/components/button'
import { CAPABILITY_INVOKE_METHOD, messageQuotes, messageQuoteFields, ErrorCode, isResourceWriteMethod, type DraftBook } from '@monkeyai/protocol'
import { connect, supportsMessageQuotes } from '@/services/acp'
import { checkedOperationRecord, clientOperations } from '@/services/acp/operations'
import type { ClientOperation } from '@/services/acp/operation-storage'
import { friendlyError } from '@/shared/errors'
import { getDraft, saveDraft, sessionDraftKey } from './drafts'
import { useSessions } from './store'

function resourceName(entry: ClientOperation): string {
  const input = entry.params.input
  const name = entry.params.name ?? (input && typeof input === 'object' && 'name' in input ? input.name : '')
  return typeof name === 'string' ? name.slice(0, 160) : ''
}

export function OperationRecovery() {
  const snapshot = useSyncExternalStore(clientOperations.subscribe, clientOperations.getSnapshot)
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [retried, setRetried] = useState(false)
  const entries = snapshot.entries.filter(entry => entry.needsAttention)
  const storageUnavailable = snapshot.error === ErrorCode.operationStorageUnavailable
  if (!entries.length && !snapshot.error) return null

  const perform = async (id: string, action: () => Promise<void>) => {
    setBusy(id); setError(null)
    try { await action() } catch (error) { setError(error instanceof Error ? error.message : ErrorCode.outcomeUnknown) }
    finally { setBusy(null) }
  }
  const open = async (entry: ClientOperation) => {
    if (!entry.sessionId) return
    await useSessions.getState().open(entry.sessionId)
    await navigate(`/sessions/${encodeURIComponent(entry.sessionId)}`)
  }
  const restore = async (entry: ClientOperation) => {
    if (!entry.context || !entry.sessionId) return
    const agent = await connect()
    // 首条消息可能已提交；只在明确失败或暂未找到时恢复输入，不自动发送。
    try {
      const message = checkedOperationRecord({ operationId: entry.context.messageId, method: '_monkeyai/session/queue', target: entry.target, sessionId: entry.sessionId, params: { id: entry.context.messageId, action: 'add' } }, await agent.request('_monkeyai/operations/get', { operationId: entry.context.messageId }))
      if (message.state !== 'failed') { await open(entry); return }
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === -32002)) throw error
    }
    const accountId = useSessions.getState().notificationScope?.accountId ?? entry.target.userId
    const key = sessionDraftKey(accountId, entry.sessionId)
    const existing = getDraft(key)
    if (existing.text || existing.files.length || messageQuotes(existing).length || existing.editing) throw new Error(ErrorCode.recoveryDraftExists)
    const drafts = await agent.request<DraftBook>('_monkeyai/drafts', {})
    const remoteDraft = drafts.sessions?.[entry.sessionId]
    if (remoteDraft && (remoteDraft.text || remoteDraft.files.length || messageQuotes(remoteDraft).length)) throw new Error(ErrorCode.recoveryDraftExists)
    const quotes = messageQuotes(entry.context)
    if (quotes.length && !supportsMessageQuotes(quotes.length, quotes.some(q => q.attachments?.length))) throw new Error(t('quote.unavailable'))
    const current = getDraft(key)
    if (current.text || current.files.length || messageQuotes(current).length || current.editing) throw new Error(ErrorCode.recoveryDraftExists)
    const draft = { text: entry.context.text, files: entry.context.attachments, ...messageQuoteFields(messageQuotes(entry.context)) }
    await agent.request('_monkeyai/draft/set', { target: { sessionId: entry.sessionId }, draft })
    saveDraft(key, draft)
    await open(entry)
  }

  return (
    <Alert className="mx-6 my-2 w-auto shrink-0">
      <AlertDescription className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <span className="font-medium">{t(storageUnavailable ? 'operationRecovery.storageTitle' : 'operationRecovery.title')}</span>
          <Button variant="outline" size="sm" disabled={!snapshot.connected || busy !== null} onClick={() => void perform('refresh', async () => { setRetried(false); await clientOperations.refresh(); setRetried(true) })}>{t(busy === 'refresh' ? 'operationRecovery.checking' : storageUnavailable ? 'operationRecovery.retryStorage' : 'operationRecovery.refresh')}</Button>
        </div>
        {entries.map(entry => (
          <div key={entry.key} className="flex flex-wrap items-center gap-2 text-sm">
            <span>{t(entry.method === CAPABILITY_INVOKE_METHOD ? 'operationRecovery.design' : isResourceWriteMethod(entry.method) ? 'operationRecovery.resource' : entry.method === 'session/new' ? 'operationRecovery.create' : entry.method === 'session/cancel' ? 'operationRecovery.cancel' : entry.method === '_monkeyai/uploads/complete' ? 'operationRecovery.upload' : entry.method === 'session/delete' || entry.method === '_monkeyai/sessions/delete' ? 'operationRecovery.delete' : entry.method === '_monkeyai/session/interaction/answer' ? 'operationRecovery.answer' : 'operationRecovery.message')}</span>
            {isResourceWriteMethod(entry.method) && entry.state === 'completed' && entry.result && typeof entry.result === 'object' && 'resourceId' in entry.result ? <span>{t('operationRecovery.resourceId', { id: String(entry.result.resourceId) })}</span> : null}
            <span className="text-muted-foreground">{t(`operationRecovery.${entry.state}`)}</span>
            {isResourceWriteMethod(entry.method) && <span className="max-w-xs truncate">{resourceName(entry)}</span>}
            {entry.method === '_monkeyai/sessions/delete' && entry.state === 'completed' && entry.result && typeof entry.result === 'object' && 'deleted' in entry.result && 'failed' in entry.result && Array.isArray(entry.result.deleted) && Array.isArray(entry.result.failed) ? <span>{t('operationRecovery.deletedSummary', { deleted: entry.result.deleted.length, failed: entry.result.failed.length })}</span> : null}
            {(entry.state === 'failed' || entry.state === 'not_found') && entry.error && <span className="text-muted-foreground">{friendlyError(entry.error, t)}</span>}
            {entry.sessionId && !(entry.method === 'session/delete' && entry.state === 'completed') && <Button variant="link" size="sm" disabled={!snapshot.connected || busy !== null} onClick={() => void perform(entry.operationId, () => open(entry))}>{t('operationRecovery.open')}</Button>}
            {entry.context && entry.sessionId && <Button variant="link" size="sm" disabled={!snapshot.connected || busy !== null} onClick={() => void perform(entry.operationId, () => restore(entry))}>{t('operationRecovery.restore')}</Button>}
            <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void perform(entry.operationId, () => clientOperations.forget(entry.operationId))}>{t('operationRecovery.dismiss')}</Button>
          </div>
        ))}
        {(snapshot.error || error) && <p role="alert">{friendlyError(error ?? snapshot.error!, t)}</p>}
        {storageUnavailable && retried && <p role="status">{t('operationRecovery.retryFailed')}</p>}
        {storageUnavailable && snapshot.storageError && <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">{t('operationRecovery.details')}</summary><p className="mt-1 break-all select-text">{snapshot.storageError}</p></details>}
        <p className="text-xs text-muted-foreground">{t(storageUnavailable && !entries.length ? 'operationRecovery.storageHint' : 'operationRecovery.hint')}</p>
      </AlertDescription>
    </Alert>
  )
}
