/**
 * [INPUT]: 依赖会话摘要与视图、专家目录、资源头像和按专家 ID 配色的默认头像。
 * [OUTPUT]: 按已确认身份展示当前专家标识，不用历史画布猜角色，资源详情缺失不清空专家；悬停显示本地化名称，头像在 28px 槽位内居中，设计专家使用 20px 小图，其余头像 24px 并复用已有资源。
 * [POS]: 侧栏会话行标识；只消费已确认身份，不按任务画布推断当前专家。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { useSessions, type SessionSummary } from '@/features/sessions/store'
import { useSettings } from '@/features/settings/store'
import { useLocalizedConfig, useLocalizedExpert } from '@/features/settings/useLocalized'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'
import { ExpertAvatarFallback } from '@/features/settings/ExpertAvatarFallback'

export function SessionExpertIcon({ session }: { session: SessionSummary }) {
  const { t } = useTranslation()
  const view = useSessions(state => state.views[session.id])
  const resources = useSettings(state => state.sessionResources[session.id])
  const config = useLocalizedConfig()
  const identity = view && (view.configurationRevision ?? 0) >= (session.configurationRevision ?? 0) ? view : session
  const snapshot = resources && (resources.configurationRevision ?? 0) >= (identity.configurationRevision ?? 0)
  const activeId = (snapshot ? resources.expert?.id : undefined) ?? identity.expertId ?? ''
  const expert = useLocalizedExpert((snapshot ? resources.expert : undefined) ?? config?.expertSummaries.find(item => item.id === activeId))
  const avatarId = activeId
  const name = expert?.name ?? (avatarId === 'monkeyai-design' ? t('home.designExpert') : avatarId || t('home.generalExpert'))
  const fallback = <ExpertAvatarFallback id={avatarId} />
  return <span className="inline-flex size-7 shrink-0 items-center justify-center" title={name}>
    <ResourceAvatar kind="expert" variant="compact" id={avatarId} path={expert?.avatar_path} className={`${avatarId === 'monkeyai-design' ? 'size-5' : 'size-6'} rounded-sm object-contain`} fallback={fallback} />
  </span>
}
