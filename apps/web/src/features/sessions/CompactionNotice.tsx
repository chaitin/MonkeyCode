import { useTranslation } from 'react-i18next'
import type { CompactionPart } from '@monkeyai/protocol'

/** 引擎压缩种类 → 文案：手动、自动、溢出触发、本地截断回退 */
export function compactionLabel(kind: string): 'manual' | 'auto' | 'overflow' | 'fallback' {
  if (kind === 'manual') return 'manual'
  if (kind === 'local_fallback' || kind === 'context_overflow_local') return 'fallback'
  if (kind === 'context_overflow') return 'overflow'
  return 'auto'
}

/** Codex 式简短信息行；触发方式留在悬停提示，本地截断回退仍明确说明。 */
export function CompactionNotice({ part }: { part: CompactionPart }) {
  const { t, i18n } = useTranslation()
  const label = compactionLabel(part.kind)
  const saved = part.tokensSaved !== undefined && part.tokensSaved >= 0 ? t('session.compaction.saved', { tokens: Math.round(part.tokensSaved).toLocaleString(i18n.language) }) : null
  return (
    <div className="message-compaction" role="note" data-kind={label} title={t('session.compaction.' + label)}>
      <span className="message-compaction-marker" aria-hidden="true">•</span>
      <span className="message-compaction-text">
        {t('session.compaction.' + (label === 'fallback' ? 'fallback' : 'manual'))}
        {saved && <> · <span className="message-compaction-detail">{saved}</span></>}
      </span>
    </div>
  )
}
