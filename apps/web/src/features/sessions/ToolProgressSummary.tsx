import { useTranslation } from 'react-i18next'
import type { ComposerActivity } from './ConversationComposer'
import './session-results.css'

/**
 * 输入框上方的工具执行进度条：引擎每隔一阵给一句话快照，这里原地替换，不往下堆。
 * 等待授权、已中断这些状态优先显示活动文案，否则进度条会盖掉更要紧的提示。
 * 运行中只让文字扫光（整屏唯一的动画），等待等状态挂静态圆点。
 */
export function ToolProgressSummary({
  progress,
  running,
  activity,
}: {
  progress: { summary: string }
  running: boolean
  activity?: ComposerActivity
}) {
  const { t } = useTranslation()
  const waiting = activity && activity !== 'running'
  const label = waiting ? t('composer.activity.' + activity) : progress.summary
  const live = running && !waiting
  return (
    <div className="tool-progress" role="status" aria-live="polite" aria-atomic="true">
      {!live && <span className="task-progress-dot" />}
      <span className={'tool-progress-label' + (live ? ' activity-shine' : '')} title={label}>
        {label}
      </span>
    </div>
  )
}
