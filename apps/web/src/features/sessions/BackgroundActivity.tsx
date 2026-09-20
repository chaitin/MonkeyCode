import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Robot01Icon } from '@hugeicons/core-free-icons'

/**
 * 输入框状态行：会话空闲但还有后台命令或子代理在跑；点击展开页头的子代理列表。
 * 图标跟那个列表的入口保持一致（SubagentMenu 也用 Robot01Icon），让人能猜到点了去哪。
 */
export function BackgroundActivity({ count, onClick }: { count: number; onClick: () => void }) {
  const { t } = useTranslation()
  return (
    <button type="button" className="composer-activity composer-background" onClick={onClick} title={t('composer.activity.backgroundHint')} role="status" aria-live="polite">
      <HugeiconsIcon icon={Robot01Icon} size={13} strokeWidth={1.7} className="composer-activity-icon" aria-hidden="true" />
      <span className="composer-activity-label">{t('composer.activity.background', { count })}</span>
    </button>
  )
}
