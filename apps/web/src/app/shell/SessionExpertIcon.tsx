/**
 * [INPUT]: 依赖会话摘要与视图、专家目录和资源头像。
 * [OUTPUT]: 展示当前专家标识，鼠标悬停头像或首字时显示本地化名称；通用与设计使用内置头像，其余复用头像或名称首字。
 * [POS]: 侧栏会话行标识；只消费已确认身份，不按任务画布推断当前专家。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useSessions, type SessionSummary } from '@/features/sessions/store'
import { useSettings } from '@/features/settings/store'
import { useLocalizedConfig, useLocalizedExpert } from '@/features/settings/useLocalized'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'

export function SessionExpertIcon({ session }: { session: SessionSummary }) {
  const { t } = useTranslation()
  const view = useSessions(state => state.views[session.id])
  const resources = useSettings(state => state.sessionResources[session.id])
  const config = useLocalizedConfig()
  const identity = view && (view.configurationRevision ?? 0) >= (session.configurationRevision ?? 0) ? view : session
  const snapshot = resources && (resources.configurationRevision ?? 0) >= (identity.configurationRevision ?? 0)
  const activeId = snapshot ? resources.expert?.id ?? '' : identity.expertId ?? (identity.configurationRevision !== undefined ? '' : undefined)
  const expert = useLocalizedExpert((snapshot ? resources.expert : undefined) ?? config?.expertSummaries.find(item => item.id === activeId))
  // 旧运行时尚未提供专家身份时才沿用设计标记；明确切回通用后不能再用它。
  const avatarId = activeId ?? (session.design ? 'monkeyai-design' : '')
  const name = expert?.name ?? (avatarId === 'monkeyai-design' ? t('home.designExpert') : avatarId || t('home.generalExpert'))
  const initial = <span className="text-[10px] font-medium text-muted-foreground">{(expert?.name ?? avatarId).slice(0, 1).toLocaleUpperCase()}</span>
  return <span className="inline-flex size-3.5 items-center justify-center" title={name}>
    <ResourceAvatar kind="expert" id={avatarId} path={expert?.avatar_path} className="size-3.5 rounded-sm object-cover" fallback={initial} />
  </span>
}
