import { useTranslation } from 'react-i18next'
import { Status, StatusIndicator, StatusLabel, type StatusProps } from '@monkeyai/ui/components/status'
import type { DisplayStatus } from './session-status'

const variants: Record<DisplayStatus, StatusProps['status']> = {
  // 黄色只留给需要你回应的请求；中断是中性的灰色
  running: 'maintenance', success: 'online', error: 'offline', interrupted: 'paused', awaitingApproval: 'degraded', awaitingInput: 'degraded',
}

export function SessionStatusBadge({ status, compact = false }: { status: DisplayStatus | null; compact?: boolean }) {
  const { t } = useTranslation()
  if (!status) return null
  const label = t(`status.${status}`)
  return <Status status={variants[status]} role={compact ? 'img' : 'status'} aria-label={compact ? label : undefined} title={label}
    className={compact ? 'mr-1 h-auto border-0 bg-transparent p-0' : 'h-6 gap-1.5 px-2 font-normal'}>
    <StatusIndicator pulse={status === 'running'} />
    {!compact && <StatusLabel>{label}</StatusLabel>}
  </Status>
}
