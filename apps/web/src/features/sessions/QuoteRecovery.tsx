/**
 * [INPUT]: 依赖包含全部独立快照的引用恢复记录、窗口目标、引用卡片和输入框注入的空稿恢复动作。
 * [OUTPUT]: 发送前确认本机备份。恢复、删除备份和失败原因随窗口语言更新，切换语言保留当前输入与备份。
 * [POS]: 不覆盖当前输入，不自动重发；存储失败阻止清稿和发送。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { messageQuotes, type ComposerDraft } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { windowTarget } from '@/services/host'
import { MessageQuoteCard } from './MessageQuote'
import { QUOTE_RECOVERY_STORAGE_ERROR, QuoteRecoveryRecords, type QuoteRecoveryEntry } from './quote-recovery'

export interface QuoteRecoveryHandle {
  prepare(draft: ComposerDraft): Promise<(accepted: boolean) => Promise<void>>
}

export function QuoteRecovery({ ref, draftKey, sessionId, disabled, onRestore }: {
  ref?: Ref<QuoteRecoveryHandle>
  draftKey: string
  sessionId: string
  disabled?: boolean
  onRestore(draft: ComposerDraft): boolean
}) {
  const { t } = useTranslation()
  const target = windowTarget()
  const scope = JSON.stringify([draftKey, target?.serverId, target?.userId, target?.machineId])
  const records = useMemo(() => new QuoteRecoveryRecords(scope, sessionId), [scope, sessionId])
  const [entries, setEntries] = useState<QuoteRecoveryEntry[]>([])
  const [error, setError] = useState<'quote.recoveryStorage' | 'quote.recoveryDraftExists' | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const active = useRef(new Set<string>())
  const mounted = useRef(true)
  const revision = useRef(0)
  const refresh = useCallback(async () => {
    const version = ++revision.current
    try {
      const saved = await records.list()
      if (mounted.current && revision.current === version) setEntries(saved)
    } catch {
      if (mounted.current && revision.current === version) setError('quote.recoveryStorage')
    }
  }, [records])
  useEffect(() => {
    mounted.current = true
    void refresh()
    return () => { mounted.current = false; revision.current++ }
  }, [refresh])

  useImperativeHandle(ref, () => ({
    async prepare(draft) {
      let entry: QuoteRecoveryEntry
      try {
        const saved = await records.list()
        entry = saved.find(value => !active.current.has(value.id) && JSON.stringify(value.draft) === JSON.stringify(draft)) ?? await records.prepare(draft)
      } catch {
        if (mounted.current) setError('quote.recoveryStorage')
        throw new Error(QUOTE_RECOVERY_STORAGE_ERROR)
      }
      active.current.add(entry.id)
      await refresh()
      let finished = false
      return async accepted => {
        if (finished) return
        finished = true
        try { if (accepted) await records.remove(entry) }
        catch { if (mounted.current) setError('quote.recoveryStorage') }
        finally { active.current.delete(entry.id); await refresh() }
      }
    },
  }))

  const saved = entries.filter(entry => !active.current.has(entry.id))
  if (!saved.length && !error) return null
  return <section className="space-y-2 py-2" aria-label={t('quote.recoveryTitle')} data-quote-recovery="">
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs font-medium">{t('quote.recoveryTitle')}</span>
      <Button type="button" variant="ghost" size="xs" disabled={busy !== null} onClick={() => { setError(null); void refresh() }}>{t('session.retry')}</Button>
    </div>
    {saved.length > 0 && <div className="max-h-48 space-y-2 overflow-y-auto" tabIndex={0} aria-label={t('quote.recoveryTitle')}>
      {saved.map(entry => <div key={entry.id} className="space-y-1" data-quote-recovery-entry="">
        {messageQuotes(entry.draft).map((quote, index) => <MessageQuoteCard key={index} quote={quote} />)}
        <p dir="auto" className="line-clamp-2 break-words whitespace-pre-wrap text-sm">{entry.draft.text}</p>
        {entry.draft.files.length > 0 && <ul aria-label={t('composer.attachments')} className="text-xs text-muted-foreground">
          {entry.draft.files.map((file, index) => <li key={index} dir="auto" className="truncate" title={file.name}>{file.name}</li>)}
        </ul>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="xs" disabled={disabled || busy !== null || active.current.size > 0} onClick={() => {
            setError(null)
            if (!onRestore(entry.draft)) setError('quote.recoveryDraftExists')
          }}>{t('quote.recoveryRestore')}</Button>
          <Button type="button" variant="ghost" size="xs" disabled={busy !== null} onClick={() => {
            setBusy(entry.id); setError(null)
            void records.remove(entry).then(refresh, () => { if (mounted.current) setError('quote.recoveryStorage') })
              .finally(() => { if (mounted.current) setBusy(null) })
          }}>{t('quote.recoveryRemove')}</Button>
        </div>
      </div>)}
    </div>}
    {error && <p role="alert" className="text-xs text-destructive">{t(error)}</p>}
    <p className="text-xs text-muted-foreground">{t('quote.recoveryHint')}</p>
  </section>
}
