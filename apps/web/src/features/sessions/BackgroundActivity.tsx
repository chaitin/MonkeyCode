import { useTranslation } from 'react-i18next'
import { Spinner } from '@monkeyai/ui/components/spinner'

/** 输入框状态行：会话空闲但还有后台命令或子代理在跑；点击切到右栏的任务页签 */
export function BackgroundActivity({ count, onClick }: { count: number; onClick: () => void }) {
  const { t } = useTranslation()
  return (
    <button type="button" className="composer-activity composer-background" onClick={onClick} title={t('tasks.title')}>
      <Spinner className="composer-activity-icon" />
      <span className="composer-activity-label">{t('composer.activity.background', { count })}</span>
    </button>
  )
}
