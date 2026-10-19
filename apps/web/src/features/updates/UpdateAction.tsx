import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Download04Icon } from '@hugeicons/core-free-icons'
import { cn } from '@monkeyai/ui/lib/utils'
import { useUpdateStatus } from './useUpdateStatus'
import { updateIndicator } from './indicator'
import { friendlyError } from '@/shared/errors'

/** 侧栏设置行尾的更新入口：真有一版可装时才出现，点它只打开更新弹窗，不连带打开设置。 */
export function UpdateAction({ onOpen }: { onOpen(): void }) {
  const { t } = useTranslation()
  const { status } = useUpdateStatus()
  const update = updateIndicator(status)
  if (!update) return null
  // 四种状态各有现成的说法：发现新版本、正在下载 X%、已就绪待重启、更新失败
  const label = t(`settings.updates.${update.state}`, { version: update.version, percent: Math.round(status.progress?.percent ?? 0), message: status.message ? friendlyError(status.message, t) : '' })
  return (
    <button type="button" className={cn('sidebar-update', update.postponed && 'is-postponed')} aria-label={label} title={label} onClick={onOpen}>
      <HugeiconsIcon icon={Download04Icon} size={14} strokeWidth={1.8} />
    </button>
  )
}
