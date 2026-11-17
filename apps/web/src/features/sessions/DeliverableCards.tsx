/**
 * [INPUT]: 明确交付列表、设备目标与页面注入的文件和浏览器入口。
 * [OUTPUT]: 每轮唯一成果区，与输入区共用等宽无边框附件条；默认六项，同目标更新不重复建卡。
 * [POS]: 点击复用工作区预览；远程回环地址不在查看端冒充可访问入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Globe02Icon } from '@hugeicons/core-free-icons'
import type { SessionDelivery } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import type { OpenWorkspaceFile } from '@/shared/workspace-reference'
import { windowTarget } from '@/services/host'
import { deliverableMode, deliveredItems } from './deliverables'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import '@/shared/ui/attachment-card.css'
import './deliverables.css'

export function DeliverableCards({ deliveries, sessionId, cwd, onOpenFile, onOpenBrowser }: {
  deliveries: SessionDelivery[]; sessionId: string; cwd: string; onOpenFile?: OpenWorkspaceFile; onOpenBrowser?: (url: string) => void
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const items = deliveredItems(deliveries)
  if (!items.length) return null
  const explanation = deliveries.filter(delivery => delivery.explanation).at(-1)?.explanation
  return <section className="deliverables" aria-label={t('deliverables.label')}>
    <div className="deliverables-heading">{t('deliverables.count', { count: items.length })}</div>
    {explanation && <p className="deliverables-explanation">{explanation}</p>}
    <div className="deliverables-list attachment-grid">
      {(expanded ? items : items.slice(0, 6)).map(item => {
        const unavailable = item.kind === 'url' && item.loopback && windowTarget()?.transport === 'relay'
        const label = unavailable ? t('deliverables.remoteLoopback') : item.target
        const content = <><span className="attachment-card-preview">{item.kind === 'url' ? <HugeiconsIcon icon={Globe02Icon} size={20} aria-hidden="true" /> : <FileTypeIcon path={item.target} size={20} />}</span><span className="deliverable-title attachment-card-title">{item.title}</span></>
        return <div className="deliverable" key={item.id}>
          {item.kind === 'url' && !unavailable && onOpenBrowser
            ? <a href={item.target} title={label} className="deliverable-link attachment-card" onClick={event => { event.preventDefault(); onOpenBrowser(item.target) }}>{content}</a>
            : <Button type="button" variant="ghost" size="sm" className="deliverable-link attachment-card" title={label} disabled={unavailable || !onOpenFile || item.kind === 'url'} onClick={() => onOpenFile?.(item.target, { label: item.title, fileRef: item.fileRef, origin: { sessionId, cwd }, mode: deliverableMode(item) })}>{content}</Button>}
          {unavailable && <small>{t('deliverables.remoteLoopback')}</small>}
        </div>
      })}
    </div>
    {items.length > 6 && <Button type="button" variant="link" size="sm" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{t(expanded ? 'deliverables.collapse' : 'deliverables.showAll', { count: items.length })}</Button>}
  </section>
}
