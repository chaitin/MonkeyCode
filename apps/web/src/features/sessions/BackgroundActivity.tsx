import { useTranslation } from 'react-i18next'
import { Spinner } from '@monkeyai/ui/components/spinner'

/**
 * 输入框状态行：会话空闲但还有后台命令或子代理在跑；点击展开页头的子代理列表。
 * 用和"任务执行中"同一个转圈：那些任务确实还在动，静止的图标看着像一句说明而不是当前状态。
 */
export function BackgroundActivity({ count, onClick }: { count: number; onClick: () => void }) {
  const { t } = useTranslation()
  return (
    <button type="button" className="composer-activity composer-background" onClick={onClick} title={t('composer.activity.backgroundHint')} role="status" aria-live="polite">
      <Spinner className="composer-activity-icon" role="presentation" aria-hidden="true" />
      <span className="composer-activity-label">{t('composer.activity.background', { count })}</span>
    </button>
  )
}
