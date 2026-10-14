/**
 * [INPUT]: 依赖设置目录里的专家摘要、会话资源状态、界面语言与资源头像。
 * [OUTPUT]: 导出 ExpertChip，在输入框工具栏标出当前对话选用的专家。
 * [POS]: composer 的专家标识；新对话可改回通用助理，已有会话只读。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon, SparklesIcon } from '@hugeicons/core-free-icons'
import { useSettings } from '@/features/settings/store'
import { useLocalizedExpert } from '@/features/settings/useLocalized'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'

/** 专家藏在「+」菜单的子菜单里，菜单一关就看不出选了谁；选了专家时在工具栏常驻标识，通用助理不显示。 */
export function ExpertChip({ sessionId, expertId, disabled, onClear }: {
  sessionId?: string
  expertId?: string
  disabled?: boolean
  onClear?(): void
}) {
  const { t } = useTranslation()
  // 与能力菜单同一解析顺序：会话资源状态优先，目录兜底。
  const expert = useLocalizedExpert(useSettings(s => (sessionId ? s.sessionResources[sessionId]?.expert : undefined)
    ?? (expertId ? s.config?.expertSummaries.find(e => e.id === expertId) : undefined)))
  if (!expert) return null
  const label = t('capabilities.experts.currentRole', { name: expert.name })
  return <span className="composer-expert" title={expert.description ? `${label}\n${expert.description}` : label}>
    <ResourceAvatar kind="expert" id={expert.id} path={expert.avatar_path} className="composer-expert-avatar"
      fallback={<HugeiconsIcon icon={SparklesIcon} size={13} strokeWidth={1.7} className="composer-expert-icon" aria-hidden="true" />} />
    <span className="composer-expert-name" aria-hidden="true">{expert.name}</span>
    <span className="sr-only">{label}</span>
    {onClear && <button type="button" className="composer-expert-clear" disabled={disabled}
      aria-label={t('capabilities.experts.useGeneral')} title={t('capabilities.experts.useGeneral')} onClick={onClear}>
      <HugeiconsIcon icon={Cancel01Icon} size={11} strokeWidth={1.8} aria-hidden="true" />
    </button>}
  </span>
}
