/**
 * [INPUT]: 从正式知识库及作者摘要读取修订状态。依赖共享图标、标签、菜单和创建者展示。
 * [OUTPUT]: 提供知识库卡片；权限跟随标题，标签位于描述下，创建者、学习进度和默认开关位于页脚；未完成学习时展示进度条。
 * [POS]: 知识库目录的展示层；整卡打开详情，编辑、共享和删除动作由分区按独立管理权限注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DraftStatus } from '../ResourceReviews'
import { useId, type MouseEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@monkeyai/ui/components/badge'
import type { KnowledgeBase } from '@monkeyai/protocol'
import { resourceSharingSummary } from '@/features/settings/resources'
import { KnowledgeBaseIcon } from '@/features/settings/KnowledgeBaseIcon'
import { ResourceActions } from '../ResourceEditor'
import { ResourceOwner } from '../ResourceList'

export function KnowledgeBaseCard({ kb, onOpen, onEdit, onShare, onDelete, defaultUse, accessLabel }: {
  kb: KnowledgeBase; onOpen(event: MouseEvent<HTMLButtonElement>): void; onEdit?: () => void; onShare?: () => void; onDelete?: () => void; defaultUse?: ReactNode; accessLabel?: string
}) {
  const { t } = useTranslation()
  const labelId = useId()
  const jobs = kb.index_job_summary
  const active = (jobs?.pending ?? 0) + (jobs?.running ?? 0)
  const failed = jobs?.failed ?? 0
  const sharing = resourceSharingSummary(kb, t)
  const progress = kb.document_count ? Math.min(100, Math.max(0, kb.learned_count / kb.document_count * 100)) : 0
  return <li className="knowledge-card resource-card" aria-labelledby={labelId}>
    <div className="resource-card-heading">
      <span className="knowledge-book resource-item-media" aria-hidden="true"><KnowledgeBaseIcon kb={kb} size={22} /></span>
      <div className="resource-card-name">
        <h3 id={labelId}><button type="button" className="knowledge-card-open resource-item-title" data-knowledge-id={kb.id} title={kb.name} onClick={onOpen}><span>{kb.name}</span></button></h3>
        {accessLabel && <span className="knowledge-access">{accessLabel}</span>}
      </div>
    </div>
    <div className="resource-card-content">
      <DraftStatus id={kb.id} name={kb.name} fallback={kb.review_status && kb.approval_id ? { id: kb.id, name: kb.name, effective: true, status: kb.review_status, approvalId: kb.approval_id, reason: kb.reason ?? '' } : undefined} />
      {kb.description?.trim() && <p className="resource-card-description">{kb.description}</p>}
      {Boolean(kb.tags?.length) && <div className="resource-card-badges">
        {kb.tags!.slice(0, 3).map(tag => <Badge key={tag.id} className="rounded-full"><span className="truncate" title={tag.name}>{tag.name}</span></Badge>)}
        {kb.tags!.length > 3 && <span className="text-xs text-muted-foreground">+{kb.tags!.length - 3}</span>}
      </div>}
    </div>
    {(onEdit || onShare || onDelete) && <div className="resource-card-actions knowledge-card-menu"><ResourceActions name={kb.name} onEdit={onEdit} onShare={onShare} onDelete={onDelete} /></div>}
    <div className="resource-card-footer">
      <div className="resource-card-meta">
        <ResourceOwner user={kb.user} />
        {sharing && <span className="resource-card-metadata" title={sharing}>{sharing}</span>}
      </div>
        <div className="knowledge-card-progress resource-card-summary">
          <div className="knowledge-progress-label">
            <span>{t('settings.knowledgeBases.counts', { learned: kb.learned_count, total: kb.document_count })}</span>
            {(active > 0 || failed > 0) && <span className="knowledge-job-count" data-failed={failed > 0 || undefined}>{[
              active > 0 && t('settings.knowledgeBases.activeCount', { count: active }),
              failed > 0 && t('settings.knowledgeBases.failedCount', { count: failed }),
            ].filter(Boolean).join(' · ')}</span>}
          </div>
          {kb.learned_count < kb.document_count && <div className="knowledge-progress-track" aria-hidden="true"><span style={{ width: `${progress}%` }} /></div>}
        </div>
      {defaultUse && <div className="resource-card-default knowledge-card-default">{defaultUse}</div>}
    </div>
  </li>
}
