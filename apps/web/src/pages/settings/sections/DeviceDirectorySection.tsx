/**
 * [INPUT]: 依赖宿主设备目录、当前账号与启动时已确认的固定窗口目标。
 * [OUTPUT]: 提供设备状态列表、同窗口切换与独立窗口入口。
 * [POS]: 设备设置的选择界面；远程窗口首帧即隔离本机开关，目标与访问凭据由 main 确认。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import type { DeviceDirectory } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'
import { host, windowTarget } from '@/services/host'
import { RemoteAccessSection } from './RemoteAccessSection'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { errorMessage } from '@/shared/errors'


export function DeviceDirectorySection() {
  const { t } = useTranslation()
  const { close } = useSettingsDialog()
  // 列表失败的原因码沿用远程访问的文案，认不出的原因给通用提示并带上代码
  const failureText = (reason: string) => /^[a-z_]{1,80}$/.test(reason) ? t(`settings.remoteAccess.reasons.${reason}`, { defaultValue: t('settings.devices.failedWithCode', { code: reason }) }) : t('settings.devices.failed')
  const account = useAuth(state => state.account)
  const scope = JSON.stringify([account?.id, account?.server.url])
  const [directory, setDirectory] = useState<DeviceDirectory | null>(null)
  const target = windowTarget()
  const [loading, setLoading] = useState(false)
  const [opening, setOpening] = useState<string | null>(null)
  const [failure, setFailure] = useState('')
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    if (target?.transport === 'relay') return
    const current = ++generation.current
    setLoading(true); setFailure('')
    try {
      const result = await host.devices.list()
      if (current === generation.current) setDirectory(result)
    } catch (error) { if (current === generation.current) setFailure(errorMessage(error)) }
    finally { if (current === generation.current) setLoading(false) }
  }, [target])
  useEffect(() => {
    setDirectory(null); setOpening(null)
    void refresh()
    return () => { generation.current++ }
  }, [scope, refresh])

  const open = async (machineId: string, newWindow = false) => {
    const current = generation.current
    setOpening(machineId); setFailure('')
    try { await host.devices.open(machineId, { newWindow }); if (!newWindow) close() }
    catch (error) { if (current === generation.current) setFailure(errorMessage(error)) }
    finally { if (current === generation.current) setOpening(null) }
  }
  if (target?.transport === 'relay') return <p className="text-sm text-muted-foreground">{t('settings.devices.remoteSettingsHint', { name: target.name })}</p>
  return <div className="flex flex-col gap-8">
    <RemoteAccessSection />
    <section className="space-y-3 border-t pt-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium">{t('settings.devices.otherDevices')}</h3>
        <Button variant="outline" size="sm" disabled={loading} onClick={() => { void refresh() }}>{t('settings.remoteAccess.refresh')}</Button>
      </div>
      {failure && <p role="alert" className="text-sm text-destructive">{failureText(failure)}</p>}
      {loading && <p role="status" className="text-sm text-muted-foreground">{t('settings.devices.loading')}</p>}
      {!loading && directory?.supported && !directory.devices.length && <p className="text-sm text-muted-foreground">{t('settings.devices.empty')}</p>}
      {directory?.devices.map(device => <div key={device.target.machineId} className="flex items-center justify-between gap-3 rounded-md border p-3">
        <div className="min-w-0 space-y-1">
          <p className="truncate text-sm font-medium">{device.target.name}{device.target.transport === 'local' ? ` · ${t('settings.remoteAccess.thisComputer')}` : ''}</p>
          <p className="text-xs text-muted-foreground">{device.platform} · {t(`settings.devices.states.${device.accessState === 'enabled' ? device.status : device.accessState}`)}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="outline" disabled={opening !== null || (device.target.transport !== 'local' && (!device.executionSupported || !device.compatible || device.status !== 'online' || device.accessState !== 'enabled'))} onClick={() => { void open(device.target.machineId) }}>{opening === device.target.machineId ? t('settings.devices.opening') : t('settings.devices.open')}</Button>
          {device.target.transport === 'relay' && <Button size="sm" variant="ghost" disabled={opening !== null || !device.executionSupported || !device.compatible || device.status !== 'online' || device.accessState !== 'enabled'} onClick={() => { void open(device.target.machineId, true) }}>{t('settings.devices.openInNewWindow')}</Button>}
        </div>
      </div>)}
    </section>
  </div>
}
