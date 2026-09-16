import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowShrink02Icon } from '@hugeicons/core-free-icons'
import type { CompactionPart } from '@monkeyai/protocol'

/** 引擎压缩种类 → 文案：手动、自动、溢出触发、本地截断回退 */
export function compactionLabel(kind: string): 'manual' | 'auto' | 'overflow' | 'fallback' {
  if (kind === 'manual') return 'manual'
  if (kind === 'local_fallback' || kind === 'context_overflow_local') return 'fallback'
  if (kind === 'context_overflow') return 'overflow'
  return 'auto'
}

/** 消息流里的一条压缩记录：低强调分隔线，标明触发方式和释放的用量 */
export function CompactionNotice({ part }: { part: CompactionPart }) {
  const { t, i18n } = useTranslation()
  const label = compactionLabel(part.kind)
  const saved = part.tokensSaved !== undefined && part.tokensSaved > 0 ? t('session.compaction.saved', { tokens: Math.round(part.tokensSaved).toLocaleString(i18n.language) }) : null
  return (
    <div className="message-compaction" role="note" data-kind={label}>
      <HugeiconsIcon icon={ArrowShrink02Icon} size={12} strokeWidth={1.7} aria-hidden="true" />
      <span>{t('session.compaction.' + label)}</span>
      {saved && <span className="message-compaction-detail">{saved}</span>}
    </div>
  )
}
