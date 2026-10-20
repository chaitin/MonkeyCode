/**
 * [INPUT]: 依赖设置目录里的专家摘要、会话资源状态、界面语言、资源头像与共享 Tooltip。
 * [OUTPUT]: 导出 ExpertChip，在输入框工具栏标出当前对话选用的专家，悬停浮层给出角色、简介与改回通用助理的提示。
 * [POS]: composer 的专家标识；新对话可改回通用助理，已有会话只读；窄栏只剩头像时靠浮层认角色。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon, SparklesIcon } from '@hugeicons/core-free-icons'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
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
  // 浮层和工具栏其它入口同款。胶囊本身不是按钮：有清除键时由它的焦点带出浮层，只读会话让胶囊可聚焦，键盘也能看到角色。
  return <Tooltip>
    <TooltipTrigger render={<span className="composer-expert" tabIndex={onClear ? undefined : 0} />}>
      <ResourceAvatar kind="expert" id={expert.id} path={expert.avatar_path} className="composer-expert-avatar"
        fallback={<HugeiconsIcon icon={SparklesIcon} size={13} strokeWidth={1.7} className="composer-expert-icon" aria-hidden="true" />} />
      <span className="composer-expert-name" aria-hidden="true">{expert.name}</span>
      <span className="sr-only">{label}</span>
      {onClear && <button type="button" className="composer-expert-clear" disabled={disabled}
        aria-label={t('capabilities.experts.useGeneral')} onClick={onClear}>
        <HugeiconsIcon icon={Cancel01Icon} size={11} strokeWidth={1.8} aria-hidden="true" />
      </button>}
    </TooltipTrigger>
    <TooltipContent side="top" align="start" sideOffset={8} className="composer-tooltip composer-expert-tooltip">
      <div className="space-y-1">
        <p className="font-medium">{label}</p>
        {expert.description && <p className="opacity-80">{expert.description}</p>}
        {onClear && <p className="opacity-60">{t('capabilities.experts.clearHint')}</p>}
      </div>
    </TooltipContent>
  </Tooltip>
}
