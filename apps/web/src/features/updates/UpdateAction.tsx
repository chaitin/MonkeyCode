/**
 * [INPUT]: 依赖宿主更新状态、共享图标与翻译。
 * [OUTPUT]: 提供侧栏更新入口，以细线图标区分可更新、下载中、待重启与失败。
 * [POS]: 底部账号行的更新操作；点击只打开更新弹窗，保留跳过与稍后提醒的显示策略。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { AlertCircleIcon, CircleArrowUp02Icon, Loading03Icon, RefreshIcon } from '@hugeicons/core-free-icons'
import { cn } from '@monkeyai/ui/lib/utils'
import { useUpdateStatus } from './useUpdateStatus'
import { updateIndicator } from './indicator'
import { friendlyError } from '@/shared/errors'

const icons = { available: CircleArrowUp02Icon, downloading: Loading03Icon, downloaded: RefreshIcon, error: AlertCircleIcon }

/** 侧栏账号行尾的更新入口：真有一版可装时才出现，点它只打开更新弹窗，不连带打开设置。 */
export function UpdateAction({ onOpen }: { onOpen(): void }) {
  const { t } = useTranslation()
  const { status } = useUpdateStatus()
  const update = updateIndicator(status)
  if (!update) return null
  // 四种状态各有现成的说法：发现新版本、正在下载 X%、已就绪待重启、更新失败
  const label = t(`settings.updates.${update.state}`, { version: update.version, percent: Math.round(status.progress?.percent ?? 0), message: status.message ? friendlyError(status.message, t) : '' })
  return (
    <button type="button" className={cn('sidebar-update', update.postponed && 'is-postponed')} data-state={update.state} aria-label={label} aria-haspopup="dialog" title={label} onClick={onOpen}>
      <HugeiconsIcon icon={icons[update.state]} size={16} strokeWidth={1.6} aria-hidden="true" className={cn(update.state === 'downloading' && 'animate-spin motion-reduce:animate-none')} />
    </button>
  )
}
