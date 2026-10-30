/**
 * [INPUT]: 依赖会话摘要与视图、专家目录和资源头像。
 * [OUTPUT]: 展示当前专家标识；通用与设计保留原图标，其余复用头像或名称首字。
 * [POS]: 侧栏会话行标识；只消费已确认身份，不按任务画布推断当前专家。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { HugeiconsIcon } from '@hugeicons/react'
import { AiBeautifyIcon, BubbleChatIcon } from '@hugeicons/core-free-icons'
import { useSessions, type SessionSummary } from '@/features/sessions/store'
import { useSettings } from '@/features/settings/store'
import { useLocalizedConfig, useLocalizedExpert } from '@/features/settings/useLocalized'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'

export function SessionExpertIcon({ session }: { session: SessionSummary }) {
  const view = useSessions(state => state.views[session.id])
  const resources = useSettings(state => state.sessionResources[session.id])
  const config = useLocalizedConfig()
  const identity = view && (view.configurationRevision ?? 0) >= (session.configurationRevision ?? 0) ? view : session
  const snapshot = resources && (resources.configurationRevision ?? 0) >= (identity.configurationRevision ?? 0)
  const activeId = snapshot ? resources.expert?.id ?? '' : identity.expertId ?? (identity.configurationRevision !== undefined ? '' : undefined)
  const expert = useLocalizedExpert((snapshot ? resources.expert : undefined) ?? config?.expertSummaries.find(item => item.id === activeId))
  // 旧运行时尚未提供专家身份时才沿用设计标记；明确切回通用后不能再用它。
  if (activeId === 'monkeyai-design' || (activeId === undefined && session.design)) {
    return <HugeiconsIcon icon={AiBeautifyIcon} size={14} strokeWidth={1.6} className="text-muted-foreground" />
  }
  if (!activeId) return <HugeiconsIcon icon={BubbleChatIcon} size={14} strokeWidth={1.6} className="text-muted-foreground" />
  const initial = <span className="text-[10px] font-medium text-muted-foreground">{(expert?.name ?? activeId).slice(0, 1).toLocaleUpperCase()}</span>
  return <ResourceAvatar kind="expert" id={activeId} path={expert?.avatar_path} className="size-3.5 rounded-sm object-cover" fallback={initial} />
}
