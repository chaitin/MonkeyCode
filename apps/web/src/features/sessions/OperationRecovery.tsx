/**
 * [INPUT]: 依赖操作恢复快照、会话入口、草稿、当前 ACP 连接及工作台提供的连接器目录。
 * [OUTPUT]: 将需要查看的提交收为一行，展开后提供恢复操作。存储异常直接显示重试与诊断入口。
 * [POS]: 已登录工作台的恢复入口；恢复输入只填写草稿并保留全部独立引用，不覆盖仅含引用的新草稿，用户自行发送。
 * 无法在当前执行端恢复引用时保留原因码，由当前窗口显示升级提示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { CAPABILITY_INVOKE_METHOD, messageQuotes, messageQuoteFields, ErrorCode, isResourceWriteMethod, type AgentConnector, type DraftBook } from '@monkeyai/protocol'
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

export function OperationRecovery({ connectors }: { connectors?: readonly Pick<AgentConnector, 'id' | 'name'>[] }) {
  const snapshot = useSyncExternalStore(clientOperations.subscribe, clientOperations.getSnapshot)
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [retried, setRetried] = useState(false)
  const entries = snapshot.entries.filter(entry => entry.needsAttention)
  const storageUnavailable = snapshot.error === ErrorCode.operationStorageUnavailable
  const canCheck = entries.some(entry => entry.state !== 'completed' && entry.state !== 'failed' && entry.state !== 'pending')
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
    if (quotes.length && !supportsMessageQuotes(quotes.length, quotes.some(q => q.attachments?.length))) throw new Error('quote_runtime_unsupported')
    const current = getDraft(key)
    if (current.text || current.files.length || messageQuotes(current).length || current.editing) throw new Error(ErrorCode.recoveryDraftExists)
    const draft = { text: entry.context.text, files: entry.context.attachments, ...messageQuoteFields(messageQuotes(entry.context)) }
    await agent.request('_monkeyai/draft/set', { target: { sessionId: entry.sessionId }, draft })
    saveDraft(key, draft)
    await open(entry)
  }

  const refreshButton = (
    <Button variant="link" size="sm" className="h-auto px-0 py-1 text-xs" disabled={!snapshot.connected || busy !== null}
      onClick={() => void perform('refresh', async () => {
        setRetried(false)
        await clientOperations.refresh()
        setRetried(true)
      })}>
      {t(busy === 'refresh' ? 'operationRecovery.checking' : storageUnavailable ? 'operationRecovery.retryStorage' : 'operationRecovery.refresh')}
    </Button>
  )
  return (
    <div className="shrink-0 border-b border-border/60 px-4 text-xs text-muted-foreground sm:px-6">
      {storageUnavailable && <div className="space-y-1 py-2">
        <div className="flex flex-wrap items-baseline gap-x-3"><span role="alert" className="font-medium text-foreground">{t('operationRecovery.storageTitle')}</span>{refreshButton}</div>
        <p>{t('operationRecovery.storageHint')}</p>
        {retried && <p role="status">{t('operationRecovery.retryFailed')}</p>}
        {snapshot.storageError && <details><summary className="cursor-pointer">{t('operationRecovery.details')}</summary><p className="mt-1 break-all select-text">{snapshot.storageError}</p></details>}
      </div>}
      {entries.length > 0 && <details>
        <summary className="w-fit cursor-pointer rounded-sm py-2 font-medium hover:text-foreground focus-visible:outline-ring">{t('operationRecovery.title', { count: entries.length })}</summary>
        <div className="max-h-[32vh] space-y-1 overflow-y-auto pb-2">
          {entries.map(entry => (
            <div key={entry.key} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span>{t(entry.method === CAPABILITY_INVOKE_METHOD ? 'operationRecovery.design' : isResourceWriteMethod(entry.method) ? 'operationRecovery.resource' : entry.method === 'session/new' ? 'operationRecovery.create' : entry.method === 'session/cancel' ? 'operationRecovery.cancel' : entry.method === '_monkeyai/uploads/complete' ? 'operationRecovery.upload' : entry.method === 'session/delete' || entry.method === '_monkeyai/sessions/delete' ? 'operationRecovery.delete' : entry.method === '_monkeyai/session/interaction/answer' ? 'operationRecovery.answer' : 'operationRecovery.message')}</span>
              {isResourceWriteMethod(entry.method) && entry.state === 'completed' && entry.result && typeof entry.result === 'object' && 'resourceId' in entry.result ? <span>{t('operationRecovery.resourceId', { id: String(entry.result.resourceId) })}</span> : null}
              <span className="text-muted-foreground">{t(`operationRecovery.${entry.state}`)}</span>
              {isResourceWriteMethod(entry.method) && <span className="max-w-xs truncate">{resourceName(entry)}</span>}
              {entry.method === '_monkeyai/sessions/delete' && entry.state === 'completed' && entry.result && typeof entry.result === 'object' && 'deleted' in entry.result && 'failed' in entry.result && Array.isArray(entry.result.deleted) && Array.isArray(entry.result.failed) ? <span>{t('operationRecovery.deletedSummary', { deleted: entry.result.deleted.length, failed: entry.result.failed.length })}</span> : null}
              {(entry.state === 'failed' || entry.state === 'not_found') && entry.error && <span className="min-w-0 break-words text-foreground">{friendlyError(entry.error, t, connectors)}</span>}
              {entry.sessionId && !(entry.method === 'session/delete' && entry.state === 'completed') && <Button variant="link" size="sm" disabled={!snapshot.connected || busy !== null} onClick={() => void perform(entry.operationId, () => open(entry))}>{t('operationRecovery.open')}</Button>}
              {entry.context && entry.sessionId && <Button variant="link" size="sm" disabled={!snapshot.connected || busy !== null} onClick={() => void perform(entry.operationId, () => restore(entry))}>{t('operationRecovery.restore')}</Button>}
              <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void perform(entry.operationId, () => clientOperations.forget(entry.operationId))}>{t('operationRecovery.dismiss')}</Button>
            </div>
          ))}
          {canCheck && !storageUnavailable && refreshButton}
        </div>
      </details>}
      {(error || snapshot.error && !storageUnavailable) && <p className="py-1" role="alert">{friendlyError(error ?? snapshot.error, t)}</p>}
    </div>
  )
}
