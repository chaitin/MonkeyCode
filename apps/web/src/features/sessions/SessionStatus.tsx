/**
 * [INPUT]: 依赖会话展示状态、共享 Status 组件与翻译。
 * [OUTPUT]: 提供 SessionStatusBadge，按调用方选项展示文字和运行脉冲。
 * [POS]: 会话状态标记的渲染层；优先级由 session-status 决定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { Status, StatusIndicator, StatusLabel, type StatusProps } from '@monkeyai/ui/components/status'
import type { DisplayStatus } from './session-status'

const variants: Record<DisplayStatus, StatusProps['status']> = {
  // 黄色只留给需要你回应的请求；中断是中性的灰色
  running: 'maintenance', success: 'online', error: 'offline', interrupted: 'paused', awaitingApproval: 'degraded', awaitingInput: 'degraded',
}

/**
 * pulse：只给侧栏这种并排很多会话、要一眼找出谁在跑的地方。会话页头本身就在看这一个会话，
 * 点不再脉冲，整屏的动画留给输入框上方的状态行。
 */
export function SessionStatusBadge({ status, compact = false, pulse = false }: { status: DisplayStatus | null; compact?: boolean; pulse?: boolean }) {
  const { t } = useTranslation()
  if (!status) return null
  const label = t(`status.${status}`)
  return <Status status={variants[status]} role={compact ? 'img' : 'status'} aria-label={compact ? label : undefined} title={label}
    className={compact ? 'mr-1 h-auto border-0 bg-transparent p-0' : 'h-6 gap-1.5 px-2 font-normal'}>
    <StatusIndicator pulse={pulse && status === 'running'} />
    {!compact && <StatusLabel>{label}</StatusLabel>}
  </Status>
}
