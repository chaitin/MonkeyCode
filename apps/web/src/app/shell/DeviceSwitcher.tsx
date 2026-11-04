/**
 * [INPUT]: 依赖宿主工作台目标、账号设备目录、窗口按钮布局、共享菜单、系统图标与状态提示，以及应用设置入口和标题栏样式。
 * [OUTPUT]: 在窗口按钮对侧提供设备菜单；入口与菜单按设备系统显示图标，远程平台未知时保留通用电脑图标；仅本机一台时隐藏，远程保留名称；目录失败仍可重试，设备切换复用独立窗口。
 * [POS]: AppShell 挂载的工作台执行位置入口；独立于侧栏状态，不接管原生窗口按钮和标题栏拖动。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import type { DeviceDirectory } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, Settings02Icon } from '@hugeicons/core-free-icons'
import { host, windowTarget } from '@/services/host'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { notifyError } from '@/shared/notify-error'
import { errorMessage } from '@/shared/errors'
import { DevicePlatformIcon } from '@/shared/DevicePlatformIcon'
import { DeviceStatus } from '@/shared/DeviceStatus'
import { deviceTitlebarSide, subscribeWindowChrome } from '../window-chrome'
import './device-switcher.css'

export function DeviceSwitcher() {
  const { t } = useTranslation()
  const { show: showSettings, isOpen: settingsOpen } = useSettingsDialog()
  const side = useSyncExternalStore(subscribeWindowChrome, () => deviceTitlebarSide(host.platform))
  // 列表失败的原因码沿用远程访问的文案，认不出的原因给通用提示并带上代码
  const failureText = (reason: string) => /^[a-z_]{1,80}$/.test(reason) ? t(`settings.remoteAccess.reasons.${reason}`, { defaultValue: t('settings.devices.failedWithCode', { code: reason }) }) : t('settings.devices.failed')
  const target = windowTarget?.()
  const [directory, setDirectory] = useState<DeviceDirectory | null>(null)
  const [checked, setChecked] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    const current = ++generation.current
    setLoading(true); setFailure('')
    try {
      const result = await host.devices.list()
      if (current === generation.current) { setDirectory(result); setFailure('') }
    } catch (error) { if (current === generation.current) setFailure(errorMessage(error)) }
    finally { if (current === generation.current) { setLoading(false); setChecked(true) } }
  }, [])
  useEffect(() => {
    if (host.kind !== 'electron' || settingsOpen) return
    const recheck = () => { void refresh() }
    recheck()
    window.addEventListener('focus', recheck)
    return () => { generation.current++; window.removeEventListener('focus', recheck) }
  }, [settingsOpen, refresh])
  if (host.kind !== 'electron') return null
  const remote = target?.transport === 'relay'
  const selected = remote ? target.machineId : 'local'
  const devices = directory?.devices.filter(device => device.target.transport === 'relay') ?? []
  // 首次读回后决定是否显示，失败不冒充“只有一台”；设置关闭和窗口重新聚焦时重查。
  if (!remote && (!checked || (directory && devices.length === 0))) return null
  const selectedDevice = remote ? devices.find(device => device.target.machineId === target.machineId) : directory?.devices.find(device => device.target.transport === 'local')
  const localPlatform = directory?.devices.find(device => device.target.transport === 'local')?.platform || host.platform
  const name = remote ? selectedDevice?.target.name ?? target.name : t('settings.remoteAccess.thisComputer')
  const open = async (id: string) => {
    setMenuOpen(false)
    setBusy(true)
    try {
      if (id === 'local') await host.devices.local()
      else await host.devices.open(id, { newWindow: true })
    } catch (error) { notifyError(error) }
    finally { setBusy(false) }
  }
  return <div className="device-switcher" data-side={side}>
    <DropdownMenu open={menuOpen} onOpenChange={value => { setMenuOpen(value); if (value) void refresh() }}>
      <DropdownMenuTrigger render={<button type="button" disabled={busy} title={name} aria-label={t('settings.devices.switchDevice', { name })} className="device-switcher-trigger" />}>
        {busy ? <Spinner className="device-switcher-icon" /> : <DevicePlatformIcon platform={remote ? selectedDevice?.platform : localPlatform} size={14} className="device-switcher-icon" />}
        <span className="min-w-0 truncate">{name}</span>
        <HugeiconsIcon icon={ArrowDown01Icon} size={12} className="device-switcher-arrow" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align={side === 'left' ? 'start' : 'end'} positionMethod="fixed" sideOffset={5} className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t('settings.devices.chooseDevice')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={selected} onValueChange={value => { if (value !== selected) void open(String(value)) }}>
            <DropdownMenuRadioItem value="local"><DevicePlatformIcon platform={localPlatform} size={16} /><span>{t('settings.remoteAccess.thisComputer')}</span></DropdownMenuRadioItem>
            {remote && !selectedDevice && <DropdownMenuRadioItem value={target.machineId}><DevicePlatformIcon size={16} /><span className="truncate">{target.name}</span></DropdownMenuRadioItem>}
            {devices.map(device => <DropdownMenuRadioItem key={device.target.machineId} value={device.target.machineId} disabled={!device.executionSupported || !device.compatible}>
              <DevicePlatformIcon platform={device.platform} size={16} />
              <span className="min-w-0 flex-1 truncate">{device.target.name}</span>
              <DeviceStatus device={device} className="shrink-0" />
            </DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        {loading && <div role="status" className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground"><Spinner className="size-3" />{t('settings.devices.loading')}</div>}
        {failure && <p role="alert" className="px-2 py-1.5 text-xs text-muted-foreground">{failureText(failure)}</p>}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => showSettings('devices')}><HugeiconsIcon icon={Settings02Icon} size={16} />{t('settings.devices.manage')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
}
