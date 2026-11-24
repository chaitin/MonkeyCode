/**
 * [INPUT]: 依赖会话的后台运行类型、已确认的数量与列表打开动作。
 * [OUTPUT]: 按类型展示后台活动。详情同步后显示数量，点击打开子任务列表。
 * [POS]: 会话空闲期间的输入框活动行，使用与侧栏一致的任务分类。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import type { sessionTaskActivity } from './session-status'

type Activity = ReturnType<typeof sessionTaskActivity>
export function BackgroundActivity({ status, counts, onClick }: { status: NonNullable<Activity['status']>; counts: Activity['counts']; onClick: () => void }) {
  const { t } = useTranslation()
  const items = counts && [
    counts.process > 0 && t('composer.activity.backgroundCommands', { count: counts.process }),
    counts.agent > 0 && t('composer.activity.backgroundAgents', { count: counts.agent }),
  ].filter(Boolean).join(t('errors.listSeparator'))
  return (
    <button type="button" className="composer-activity composer-background" onClick={onClick} title={t('composer.activity.backgroundHint')} aria-live="polite">
      <span className="composer-activity-label activity-shine">{items ? t('composer.activity.backgroundRunning', { items }) : t(`status.${status}`)}</span>
    </button>
  )
}
