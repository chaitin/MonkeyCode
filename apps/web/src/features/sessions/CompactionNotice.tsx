import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { FileZipIcon } from '@hugeicons/core-free-icons'
import type { CompactionPart } from '@monkeyai/protocol'

/** 引擎压缩种类 → 文案：手动、自动、溢出触发、本地截断回退 */
export function compactionLabel(kind: string): 'manual' | 'auto' | 'overflow' | 'fallback' {
  if (kind === 'manual') return 'manual'
  if (kind === 'local_fallback' || kind === 'context_overflow_local') return 'fallback'
  if (kind === 'context_overflow') return 'overflow'
  return 'auto'
}

/** 同一次压缩展示当前状态；成功后才显示释放量。 */
export function CompactionNotice({ part }: { part: CompactionPart }) {
  const { t, i18n } = useTranslation()
  const label = compactionLabel(part.kind)
  const stateLabel = part.status === 'in_progress' ? 'starting' : part.status
  const saved = !stateLabel && part.tokensSaved !== undefined && part.tokensSaved >= 0 ? t('session.compaction.saved', { tokens: Math.round(part.tokensSaved).toLocaleString(i18n.language) }) : null
  return (
    <div className="message-compaction" role={stateLabel ? 'status' : 'note'} data-kind={label} data-status={part.status} title={t('session.compaction.' + (stateLabel ?? label))}>
      <HugeiconsIcon icon={FileZipIcon} size={14} strokeWidth={1.6} className="message-compaction-marker" aria-hidden="true" />
      <span className="message-compaction-text">
        {t('session.compaction.' + (stateLabel ?? (label === 'fallback' ? 'fallback' : 'manual')))}
        {saved && <> · <span className="message-compaction-detail">{saved}</span></>}
      </span>
    </div>
  )
}
