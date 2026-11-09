import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { FileZipIcon } from '@hugeicons/core-free-icons'
import type { CompactionPart } from '@monkeyai/protocol'

/** 引擎压缩种类 → 文案：手动、自动、溢出触发、本地截断回退 */
export function compactionLabel(kind: string): 'manual' | 'auto' | 'overflow' | 'fallback' {
  if (kind === 'manual') return 'manual'
  if (kind === 'local_fallback') return 'fallback'
  if (kind === 'context_overflow' || kind === 'context_overflow_local') return 'overflow'
  return 'auto'
}

/** 结果与释放量始终可见；规模按需展开，未达目标不藏在详情中。 */
export function CompactionNotice({ part }: { part: CompactionPart }) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const detailsId = useId()
  const label = compactionLabel(part.kind)
  const stateLabel = part.status === 'in_progress' ? 'starting' : part.status
  const format = (tokens: number) => Math.round(tokens).toLocaleString(i18n.language)
  const saved = !stateLabel && part.tokensSaved !== undefined && part.tokensSaved >= 0 ? t('session.compaction.saved', { tokens: format(part.tokensSaved) }) : null
  const counts: Array<[string, number | undefined]> = [
    ['before', part.beforeTokens], ['after', part.afterTokens],
    ['trigger', part.triggerTokens], ['target', part.targetTokens],
  ]
  const details = stateLabel ? [] : counts.filter((entry): entry is [string, number] => entry[1] !== undefined && Number.isFinite(entry[1]) && entry[1] >= 0)
  const missed = !stateLabel && part.targetReached === false && part.afterTokens !== undefined && part.targetTokens !== undefined
  return (
    <div className="message-compaction" role={stateLabel ? 'status' : 'note'} data-kind={label} data-status={part.status} title={t('session.compaction.' + (stateLabel ?? label))}>
      <HugeiconsIcon icon={FileZipIcon} size={14} strokeWidth={1.6} className="message-compaction-marker" aria-hidden="true" />
      <span className="message-compaction-text">
        {t('session.compaction.' + (stateLabel ?? label))}
        {saved && <> · <span className="message-compaction-detail">{saved}</span></>}
      </span>
      {missed && <span className="message-compaction-warning">{t('session.compaction.targetMissed', { tokens: format(part.afterTokens!), target: format(part.targetTokens!) })}</span>}
      {details.length > 0 && <button type="button" className="message-compaction-toggle" aria-expanded={open} aria-controls={detailsId} aria-label={t('session.compaction.detail.' + (open ? 'collapse' : 'expand'))} onClick={() => setOpen(!open)}>
        {t('session.compaction.detail.expandShort')}
      </button>}
      {details.length > 0 && open && <dl id={detailsId} className="message-compaction-details select-text">
        {details.map(([name, tokens]) => <div key={name}><dt>{t('session.compaction.detail.' + name)}</dt><dd>{format(tokens)} tokens</dd></div>)}
      </dl>}
    </div>
  )
}
