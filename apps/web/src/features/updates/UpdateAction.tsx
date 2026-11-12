/**
 * [INPUT]: 依赖调用方的更新状态与检查动作、共享菜单 / 按钮、更新弹窗和翻译。
 * [OUTPUT]: 统一检查 / 查看更新的刷新图标、文案、红点和点击行为；检查时旋转，已有结果直接打开弹窗；菜单项在有新版本时于行尾写出版本号；安装包未配置更新服务时不渲染入口。
 * [POS]: 账号菜单与设置页共用的更新入口，安装复检至安装结束禁用；调用方只选择菜单项或普通按钮。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import type { UpdateStatus } from '@monkeyai/host-bridge'
import { HugeiconsIcon } from '@hugeicons/react'
import { RefreshIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { DropdownMenuItem } from '@monkeyai/ui/components/dropdown-menu'
import { useUpdateDialog } from './dialog-store'
import { updateIndicator } from './indicator'
import { UpdateBadge } from './UpdateBadge'

interface UpdateActionProps {
  status: UpdateStatus
  check(): Promise<void>
  variant?: 'button' | 'menu'
}

export function UpdateAction({ status, check, variant = 'button' }: UpdateActionProps) {
  const { t } = useTranslation()
  const show = useUpdateDialog(state => state.show)
  // 安装包没有配置更新服务：宿主只会回一句「尚未配置」，没有可点的入口，菜单和设置页都不出现
  if (status.state === 'unconfigured') return null
  const checking = status.state === 'checking'
  const installing = status.state === 'installing' || Boolean(status.installPending)
  const available = updateIndicator(status)
  const view = Boolean(available) || ['downloading', 'downloaded'].includes(status.state)
  const label = t(installing ? 'settings.updates.installing' : checking ? 'settings.updates.checking' : view ? 'settings.updates.view' : 'settings.updates.check')
  const props = {
    'aria-haspopup': 'dialog' as const,
    'aria-busy': checking || installing,
    disabled: installing,
    onClick: () => {
      show()
      // 继续查看现有结果或进度；只有手动检查才请求宿主，避免重置已发现的版本。
      if (!view && !checking && !installing) void check()
    },
  }
  const content = (
    <>
      <HugeiconsIcon icon={RefreshIcon} size={16} strokeWidth={1.6} aria-hidden="true" className={checking ? 'animate-spin motion-reduce:animate-none' : undefined} />
      {label}
      {variant === 'menu' && available?.version && <span className="sidebar-account-aside" aria-hidden="true">{available.version}</span>}
      <UpdateBadge status={status} className={variant === 'menu' ? (available?.version ? undefined : 'ml-auto') : 'ml-1'} />
    </>
  )
  return variant === 'menu'
    ? <DropdownMenuItem {...props}>{content}</DropdownMenuItem>
    : <Button size="sm" variant="outline" {...props}>{content}</Button>
}
