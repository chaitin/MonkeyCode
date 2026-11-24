/**
 * [INPUT]: 依赖配对弹窗开关、Hugeicons 的手机同步图标与侧栏按钮样式。
 * [OUTPUT]: 侧栏账号行里、设置齿轮左边的手机配对入口；点击只投递 show()，弹窗由 AppShell 的宿主渲染。
 * [POS]: 侧栏的快捷配对入口；与账号设备菜单共用同一个开关与同一份会话缓存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ComputerPhoneSyncIcon } from '@hugeicons/core-free-icons'
import { cn } from '@monkeyai/ui/lib/utils'
import { host } from '@/services/host'
import { IconButtonTip } from '@/shared/ui/IconButtonTip'
import { usePairingDialog } from './pairing-dialog'

export function PhonePairingButton({ className = 'sidebar-user-settings', compact = false }: { className?: string; compact?: boolean } = {}) {
  const { t } = useTranslation()
  const open = usePairingDialog(state => state.open)
  const show = usePairingDialog(state => state.show)
  // 没有配对能力时不给入口：账号设备菜单也用同一条判断。
  if (!host.pairing) return null
  return (
    <IconButtonTip label={t('nav.phonePairing')} side={compact ? 'right' : 'top'}>
      <button type="button" className={cn(className, open && 'is-active')} aria-label={t('nav.phonePairing')}
        aria-haspopup="dialog" aria-expanded={open} onClick={show}>
        <HugeiconsIcon icon={ComputerPhoneSyncIcon} size={16} strokeWidth={1.6} />
      </button>
    </IconButtonTip>
  )
}
