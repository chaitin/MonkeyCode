/**
 * [INPUT]: 依赖宿主确认的工作台目标、账号设备目录、侧栏控件与应用设置入口。
 * [OUTPUT]: 提供侧栏设备菜单，选择设备并收纳弹出、关闭和管理动作。
 * [POS]: 会话导航的执行位置入口；常态只显示设备名，不占用对话区域。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DeviceDirectory } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, Cancel01Icon, ComputerIcon, LinkSquare01Icon, Settings02Icon } from '@hugeicons/core-free-icons'
import { host, windowTarget } from '@/services/host'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { SidebarGroup, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@monkeyai/ui/components/sidebar'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { notifyError } from '@/shared/notify-error'
import { errorMessage } from '@/shared/errors'


export function DeviceSwitcher() {
  const { t } = useTranslation()
  const { show: showSettings } = useSettingsDialog()
  // 列表失败的原因码沿用远程访问的文案，认不出的原因给通用提示并带上代码
  const failureText = (reason: string) => /^[a-z_]{1,80}$/.test(reason) ? t(`settings.remoteAccess.reasons.${reason}`, { defaultValue: t('settings.devices.failedWithCode', { code: reason }) }) : t('settings.devices.failed')
  const target = windowTarget?.()
  const [directory, setDirectory] = useState<DeviceDirectory | null>(null)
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
    finally { if (current === generation.current) setLoading(false) }
  }, [])
  useEffect(() => () => { generation.current++ }, [])
  if (host.kind !== 'electron') return null
  const remote = target?.transport === 'relay'
  const selected = remote ? target.machineId : 'local'
  const devices = directory?.devices.filter(device => device.target.transport === 'relay') ?? []
  const name = remote ? target.name : t('settings.remoteAccess.thisComputer')
  const open = async (id: string, newWindow = false) => {
    setMenuOpen(false)
    setBusy(true)
    try {
      if (id === 'local') await host.devices.local()
      else await host.devices.open(id, { newWindow })
    } catch (error) { notifyError(error) }
    finally { setBusy(false) }
  }
  return <SidebarGroup className="sidebar-device shrink-0 px-2.5 py-0.5 group-data-[collapsible=icon]:px-2">
    <SidebarMenu><SidebarMenuItem>
      <DropdownMenu open={menuOpen} onOpenChange={value => { setMenuOpen(value); if (value) void refresh() }}>
        <DropdownMenuTrigger render={<SidebarMenuButton disabled={busy} tooltip={name} aria-label={t('settings.devices.switchDevice', { name })} className="text-muted-foreground hover:text-sidebar-foreground" />}>
          {busy ? <Spinner className="size-4" /> : <HugeiconsIcon icon={ComputerIcon} size={16} strokeWidth={1.6} />}
          <span className="min-w-0 flex-1 truncate group-data-[collapsible=icon]:hidden">{name}</span>
          <HugeiconsIcon icon={ArrowDown01Icon} size={12} className="ml-auto opacity-60 group-data-[collapsible=icon]:hidden" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={5} className="w-64">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t('settings.devices.chooseDevice')}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={selected} onValueChange={value => { if (value !== selected) void open(String(value)) }}>
              <DropdownMenuRadioItem value="local"><HugeiconsIcon icon={ComputerIcon} size={16} /><span>{t('settings.remoteAccess.thisComputer')}</span></DropdownMenuRadioItem>
              {remote && !devices.some(device => device.target.machineId === target.machineId) && <DropdownMenuRadioItem value={target.machineId}><HugeiconsIcon icon={ComputerIcon} size={16} /><span className="truncate">{target.name}</span></DropdownMenuRadioItem>}
              {devices.map(device => <DropdownMenuRadioItem key={device.target.machineId} value={device.target.machineId} disabled={!device.executionSupported || !device.compatible}>
                <HugeiconsIcon icon={ComputerIcon} size={16} />
                <span className="min-w-0 flex-1 truncate">{device.target.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{t(`settings.devices.states.${device.accessState === 'enabled' ? device.status : device.accessState}`)}</span>
              </DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          {loading && <div role="status" className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground"><Spinner className="size-3" />{t('settings.devices.loading')}</div>}
          {failure && <p role="alert" className="px-2 py-1.5 text-xs text-muted-foreground">{failureText(failure)}</p>}
          <DropdownMenuSeparator />
          {remote && <>
            <DropdownMenuItem onClick={() => { void open(target.machineId, true) }}><HugeiconsIcon icon={LinkSquare01Icon} size={16} />{t('settings.devices.openInNewWindow')}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => { void host.devices.close().catch(notifyError) }}><HugeiconsIcon icon={Cancel01Icon} size={16} />{t('settings.devices.closeWorkbench')}</DropdownMenuItem>
            <DropdownMenuSeparator />
          </>}
          <DropdownMenuItem onClick={() => showSettings('devices')}><HugeiconsIcon icon={Settings02Icon} size={16} />{t('settings.devices.manage')}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem></SidebarMenu>
  </SidebarGroup>
}
