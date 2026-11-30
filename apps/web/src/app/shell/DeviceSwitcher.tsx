/**
 * [INPUT]: 依赖宿主工作台目标、账号设备目录、共享菜单与系统图标、可选行尾触发器，以及应用设置入口。
 * [OUTPUT]: 为账号子菜单与远程连接行尾共用设备列表；每次展开刷新可切换设备，勾选当前设备，保留本机、设备管理与「连接手机 APP」入口；其他设备在独立窗口打开。
 * 侧栏菜单向主内容展开。
 * [POS]: 侧栏与标题栏胶囊的设备选择入口；目录失败可原位重试，卸载后丢弃未完成响应。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { DeviceDirectory } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { ComputerIcon, ComputerPhoneSyncIcon, Settings02Icon } from '@hugeicons/core-free-icons'
import { host, windowTarget } from '@/services/host'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { usePairingDialog } from '@/features/pairing/pairing-dialog'
import { notifyError } from '@/shared/notify-error'
import { errorMessage } from '@/shared/errors'
import { DevicePlatformIcon } from '@/shared/DevicePlatformIcon'

export function DeviceSwitcher({ trigger, placement }: { trigger?: ReactElement; placement?: 'titlebar' } = {}) {
  const { t, i18n } = useTranslation()
  const { show: showSettings } = useSettingsDialog()
  const target = windowTarget?.()
  const [directory, setDirectory] = useState<DeviceDirectory | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  // 弹窗宿主挂在 AppShell，这里只投递打开请求；菜单自己收起，弹窗不受影响。
  const showPairing = usePairingDialog(state => state.show)
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [])
  const refresh = async () => {
    const current = ++generation.current
    setLoading(true); setFailure('')
    try {
      const result = await host.devices.list()
      if (current === generation.current) setDirectory(result)
    } catch (error) { if (current === generation.current) setFailure(errorMessage(error)) }
    finally { if (current === generation.current) setLoading(false) }
  }
  if (host.kind !== 'electron') return null
  const remote = target?.transport === 'relay'
  const selected = remote ? target.machineId : 'local'
  const devices = directory?.devices.filter(device => device.target.transport === 'relay' && device.executionSupported && device.compatible && device.status === 'online' && device.accessState === 'enabled') ?? []
  const selectedDevice = remote ? directory?.devices.find(device => device.target.machineId === target.machineId) : undefined
  const localPlatform = directory?.devices.find(device => device.target.transport === 'local')?.platform || host.platform
  const failureText = /^[a-z_]{1,80}$/.test(failure) ? t(`settings.remoteAccess.reasons.${failure}`, { defaultValue: t('settings.devices.failedWithCode', { code: failure }) }) : t('settings.devices.failed')
  const open = async (id: string) => {
    if (busy || id === selected) return
    setMenuOpen(false)
    setBusy(true)
    try {
      if (id === 'local') await host.devices.local()
      else await host.devices.open(id, { newWindow: true })
    } catch (error) { notifyError(error) }
    finally { setBusy(false) }
  }
  const onOpenChange = (value: boolean) => { setMenuOpen(value); if (value) void refresh() }
  const items = <>
      <DropdownMenuRadioGroup value={selected} onValueChange={value => { void open(String(value)) }}>
        <DropdownMenuRadioItem value="local" disabled={busy} closeOnClick={remote}>
          <DevicePlatformIcon platform={localPlatform} size={16} />
          <span>{t('settings.remoteAccess.thisComputer')}</span>
        </DropdownMenuRadioItem>
        {remote && !devices.some(device => device.target.machineId === selected) && <DropdownMenuRadioItem value={selected} closeOnClick={false}>
          <DevicePlatformIcon platform={selectedDevice?.platform} size={16} />
          <span className="min-w-0 flex-1 truncate" title={selectedDevice?.target.name ?? target.name}>{selectedDevice?.target.name ?? target.name}</span>
        </DropdownMenuRadioItem>}
        {devices.map(device => <DropdownMenuRadioItem key={device.target.machineId} value={device.target.machineId} disabled={busy || loading || Boolean(failure)} closeOnClick={device.target.machineId !== selected}>
          <DevicePlatformIcon platform={device.platform} size={16} />
          <span className="min-w-0 flex-1 truncate" title={device.target.name}>{device.target.name}</span>
        </DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
      {loading && <div role="status" className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground"><Spinner className="size-3" />{t('settings.devices.loading')}</div>}
      {failure && <>
        <p role="alert" className="px-2 py-1.5 text-xs text-muted-foreground">{failureText}</p>
        <DropdownMenuItem closeOnClick={false} onClick={() => { void refresh() }}>{t('settings.remoteAccess.refresh')}</DropdownMenuItem>
      </>}
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => showSettings('devices')}><HugeiconsIcon icon={Settings02Icon} size={16} />{t('settings.devices.manage')}</DropdownMenuItem>
      {/* 连接手机就在设备菜单里：和切设备同一件事，只是把手机接进来。
          弹窗宿主在 AppShell，菜单收起后它照常存在。 */}
      {host.pairing && <DropdownMenuItem onClick={() => showPairing()}>
        <HugeiconsIcon icon={ComputerPhoneSyncIcon} size={16} />{t('nav.phonePairing')}
      </DropdownMenuItem>}
  </>
  return trigger ? <DropdownMenu open={menuOpen} onOpenChange={onOpenChange}>
    <DropdownMenuTrigger render={trigger} disabled={busy} />
    <DropdownMenuContent side={placement === 'titlebar' ? 'bottom' : i18n.dir() === 'rtl' ? 'left' : 'right'} align={placement === 'titlebar' ? 'end' : 'start'} className="sidebar-popup sidebar-device-menu w-64">{items}</DropdownMenuContent>
  </DropdownMenu> : <DropdownMenuSub open={menuOpen} onOpenChange={onOpenChange}>
    <DropdownMenuSubTrigger disabled={busy}>
      {busy ? <Spinner className="size-4" /> : <HugeiconsIcon icon={ComputerIcon} size={16} strokeWidth={1.6} />}
      {t('settings.sections.devices')}
    </DropdownMenuSubTrigger>
    <DropdownMenuSubContent className="sidebar-popup sidebar-device-menu w-64">{items}</DropdownMenuSubContent>
  </DropdownMenuSub>
}
