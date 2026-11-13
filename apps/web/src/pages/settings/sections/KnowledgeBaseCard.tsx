/**
 * [INPUT]: 依赖知识库摘要、资料夹图标、共享资源菜单和创建者展示。
 * [OUTPUT]: 提供紧凑知识库卡片；标题下合并检索方式与标签，底部并列创建者和新对话默认开关。
 * [POS]: 知识库目录的展示层；整卡打开详情，编辑、共享和删除动作由分区按独立管理权限注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useId, type MouseEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { LibraryIcon } from '@hugeicons/core-free-icons'
import type { KnowledgeBase } from '@monkeyai/protocol'
import { resourceSharingSummary } from '@/features/settings/resources'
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
  return <li className="knowledge-card" aria-labelledby={labelId}>
    <div className="knowledge-card-top">
      <span className="knowledge-book" aria-hidden="true"><HugeiconsIcon icon={LibraryIcon} size={22} strokeWidth={1.5} /></span>
      <div className="knowledge-card-title">
        <h3 id={labelId}><button type="button" className="knowledge-card-open" data-knowledge-id={kb.id} title={kb.name} onClick={onOpen}><span>{kb.name}</span></button></h3>
        <div className="knowledge-card-subtitle">
          {accessLabel && <span className="knowledge-retrieval">{accessLabel}</span>}
          <span className="knowledge-retrieval">{t(kb.embedding_configured ? 'settings.knowledgeBases.hybrid' : 'settings.knowledgeBases.lexical')}</span>
          {(kb.tags?.length || sharing) ? <div className="knowledge-card-tags">{kb.tags?.map(tag => <span key={tag.id} title={tag.name}>{tag.name}</span>)}{sharing && <span title={sharing}>{sharing}</span>}</div> : null}
        </div>
      </div>
      {(onEdit || onShare || onDelete) && <div className="knowledge-card-menu"><ResourceActions name={kb.name} onEdit={onEdit} onShare={onShare} onDelete={onDelete} /></div>}
    </div>
    <p className="knowledge-description" title={kb.description || undefined}>{kb.description || t('settings.knowledgeBases.noDescription')}</p>
    <div className="knowledge-card-progress">
      <div className="knowledge-progress-label">
        <span>{t('settings.knowledgeBases.counts', { learned: kb.learned_count, total: kb.document_count })}</span>
        {(active > 0 || failed > 0) && <span className="knowledge-job-count" data-failed={failed > 0 || undefined}>{[
          active > 0 && t('settings.knowledgeBases.activeCount', { count: active }),
          failed > 0 && t('settings.knowledgeBases.failedCount', { count: failed }),
        ].filter(Boolean).join(' · ')}</span>}
      </div>
      <div className="knowledge-progress-track" aria-hidden="true"><span style={{ width: `${progress}%` }} /></div>
    </div>
    <div className="knowledge-card-footer">
      <ResourceOwner user={kb.user} />
      {defaultUse && <div className="knowledge-card-default" title={t('settings.liveResources.defaultsHint')}><span>{t('settings.resources.defaultUse')}</span>{defaultUse}</div>}
    </div>
  </li>
}
