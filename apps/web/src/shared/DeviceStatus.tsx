/**
 * [INPUT]: 依赖设备目录状态、中英文文案与共享 Tooltip。
 * [OUTPUT]: 提供 DeviceStatus；仅需用户处理的状态显示一句恢复提示，按桌面与独立运行区分操作位置。
 * [POS]: 设备设置与工作台设备菜单共用的状态展示，不发起连接或修改设备状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import type { RemoteDevice } from '@monkeyai/protocol'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'

export function DeviceStatus({ device, indicator = false, className = '' }: { device: RemoteDevice; indicator?: boolean; className?: string }) {
  const { t } = useTranslation()
  const hintId = useId()
  const state = device.accessState === 'enabled' ? device.status : device.accessState
  const hint = state === 'disabled' || state === 'revoked' ? 'accessOff'
    : state === 'offline' || state === 'auth_required' || state === 'incompatible' ? state : null
  const mode = device.deploymentMode === 'standalone' ? 'standalone' : 'desktop'
  const available = device.executionSupported && device.compatible && state === 'online'
  const classes = `flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground ${className}`
  const content = <>
    {indicator && <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${available ? 'bg-emerald-500 dark:bg-emerald-400' : 'bg-muted-foreground/35'}`} />}
    <span className="truncate">{t(`settings.devices.states.${state}`)}</span>
  </>
  if (!hint) return <span className={classes} data-device-status={state}>{content}</span>
  return <Tooltip>
    <TooltipTrigger render={<span tabIndex={0} data-device-status={state} aria-describedby={hintId} className={`${classes} cursor-help rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring`} />}>
      {content}
    </TooltipTrigger>
    <TooltipContent id={hintId} role="tooltip" side="right" className="max-w-64 leading-relaxed">{t(`settings.devices.hints.${mode}.${hint}`)}</TooltipContent>
  </Tooltip>
}
