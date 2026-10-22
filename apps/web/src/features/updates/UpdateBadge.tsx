/**
 * [INPUT]: 依赖更新状态、共享指示规则和翻译。
 * [OUTPUT]: 提供统一的更新红点及读屏版本说明，跳过或没有可用更新时隐藏。
 * [POS]: 账号头像、更新操作与设置导航共用的更新提醒。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { UpdateStatus } from '@monkeyai/host-bridge'
import { useTranslation } from 'react-i18next'
import { cn } from '@monkeyai/ui/lib/utils'
import { updateIndicator } from './indicator'

export function UpdateBadge({ status, className }: { status: UpdateStatus; className?: string }) {
  const { t } = useTranslation()
  const update = updateIndicator(status)
  if (!update) return null
  return <>
    <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full bg-destructive', className)} />
    <span className="sr-only">{t('settings.updates.available', { version: update.version })}</span>
  </>
}
