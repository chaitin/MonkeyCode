/**
 * [INPUT]: 依赖宿主设备目录、独立 runtime 发行版本、账号云电脑状态、固定窗口目标和共享确认弹窗。
 * [OUTPUT]: 展示本机、云电脑与已分类的其他设备。独立 Linux runtime 名称旁提供桌面发行源新版本的升级指引。按窗口语言说明改名结果和远程登记移除结果。
 * [POS]: 设备设置的选择界面；远程窗口首帧即隔离本机开关，目标与访问凭据由 main 确认。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUpRight01Icon, RefreshIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import { DropdownMenuItem } from '@monkeyai/ui/components/dropdown-menu'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { isDeviceAlias, type DeviceDirectory, type DeviceTarget, type RemoteDevice } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'
import { host, windowTarget } from '@/services/host'
import { RemoteAccessSection } from './RemoteAccessSection'
import { errorMessage, friendlyError } from '@/shared/errors'
import { DevicePlatformIcon } from '@/shared/DevicePlatformIcon'
import { DeviceStatus } from '@/shared/DeviceStatus'
import { AddDeviceDialog } from './AddDeviceDialog'
import { RuntimeUpgradeGuide } from './RuntimeUpgradeGuide'
import { ResourceActions, ResourceDialog } from '../ResourceEditor'
import { useCloudComputers } from '@/features/settings/useCloudComputers'
import { useStandaloneRuntimeUpdates } from '@/features/settings/useStandaloneRuntimeUpdates'
import { CloudComputersSection } from './CloudComputersSection'


export function DeviceDirectorySection() {
  const account = useAuth(state => state.account)
  return <DeviceDirectoryContent key={JSON.stringify([account?.id, account?.server.url, account?.user.id])} />
}

function DeviceDirectoryContent() {
  const { t } = useTranslation()
  // 列表失败的原因码沿用远程访问的文案，认不出的原因给通用提示并带上代码
  const failureText = (reason: string) => /^[a-z_]{1,80}$/.test(reason) ? t(`settings.remoteAccess.reasons.${reason}`, { defaultValue: t('settings.devices.failedWithCode', { code: reason }) }) : t('settings.devices.failed')
  const [directory, setDirectory] = useState<DeviceDirectory | null>(null)
  const [classifiedDirectory, setClassifiedDirectory] = useState<DeviceDirectory | null>(null)
  const [accessReady, setAccessReady] = useState(false)
  const markAccessReady = useCallback(() => setAccessReady(true), [])
  const target = windowTarget()
  const [loading, setLoading] = useState(false)
  const [opening, setOpening] = useState<string | null>(null)
  const [editing, setEditing] = useState<DeviceTarget | null>(null)
  const [removing, setRemoving] = useState<RemoteDevice | null>(null)
  const [failure, setFailure] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [creatingCloud, setCreatingCloud] = useState(false)
  const cloud = useCloudComputers(target?.transport !== 'relay', refreshKey)
  const generation = useRef(0)
  const active = useRef(true)
  const refresh = useCallback(async () => {
    if (target?.transport === 'relay') return
    const current = ++generation.current
    setLoading(true)
    try {
      const result = await host.devices.list()
      if (current === generation.current) { setDirectory(result); setFailure('') }
    } catch (error) { if (current === generation.current) setFailure(errorMessage(error)) }
    finally { if (current === generation.current) setLoading(false) }
  }, [target])
  useEffect(() => {
    active.current = true
    void refresh()
    return () => { active.current = false; generation.current++ }
  }, [refresh])

  const open = async (machineId: string) => {
    setOpening(machineId); setFailure('')
    try { await host.devices.open(machineId, { newWindow: true }) }
    catch (error) { if (active.current) setFailure(errorMessage(error)) }
    finally { if (active.current) setOpening(null) }
  }
  const updateRows = (update: (rows: DeviceDirectory['devices']) => DeviceDirectory['devices']) => {
    if (!active.current) return
    // 服务端已确认写入；旧请求和云设备分类期间展示的快照都不能还原旧行。
    generation.current++
    setLoading(false); setFailure('')
    const apply = (value: DeviceDirectory | null) => value && { ...value, devices: update(value.devices) }
    setDirectory(apply)
    setClassifiedDirectory(apply)
  }
  const rename = async ({ serverId, userId, machineId }: DeviceTarget, alias: string) => {
    await host.devices.rename({ serverId, userId, machineId }, alias)
    updateRows(rows => rows.map(row => row.target.machineId === machineId ? { ...row, target: { ...row.target, name: alias } } : row))
  }
  const remove = async ({ serverId, userId, machineId }: DeviceTarget) => {
    await host.devices.remove({ serverId, userId, machineId })
    updateRows(rows => rows.filter(row => row.target.machineId !== machineId))
  }
  const local = directory?.devices.find(device => device.target.transport === 'local')
  const directoryReady = directory !== null || !!failure
  const localReady = directoryReady && accessReady
  const needsIndex = directory?.devices.some(device => device.target.transport === 'relay' && !cloud.machineIds.has(device.target.machineId))
  const classifying = needsIndex && cloud.machinesLoading
  const classificationIssue = needsIndex ? cloud.machinesIssue : null
  const refreshAll = () => {
    if (!classifying && !classificationIssue) setClassifiedDirectory(directory)
    setRefreshKey(value => value + 1)
    void refresh()
  }
  const visibleDirectory = classifying || classificationIssue ? classifiedDirectory : directory
  const devices = visibleDirectory?.devices.filter(device => device.target.transport === 'relay' && !cloud.machineIds.has(device.target.machineId)) ?? []
  const runtimeUpdateFor = useStandaloneRuntimeUpdates(devices, refreshKey)
  const removalUnavailable = cloud.machinesLoading || !!cloud.machinesIssue
  const actions = (device: RemoteDevice) => <ResourceActions name={device.target.name}>
    <DropdownMenuItem disabled={device.target.transport === 'relay' && !!classificationIssue} onClick={() => setEditing(device.target)}>{t('settings.devices.rename')}</DropdownMenuItem>
    {device.target.transport === 'relay' && <DropdownMenuItem variant="destructive" disabled={removalUnavailable} onClick={() => setRemoving(device)}>{t('settings.devices.removeAction')}</DropdownMenuItem>}
  </ResourceActions>
  if (target?.transport === 'relay') return <p className="text-sm text-muted-foreground">{t('settings.devices.remoteSettingsHint', { name: target.name })}</p>
  return <div data-device-settings className="flex min-w-0 flex-col gap-7">
    <header className="flex items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">{t('settings.sections.devices')}</h2>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button variant="ghost" size="icon-sm" disabled={loading} aria-label={t('settings.remoteAccess.refresh')} title={t('settings.remoteAccess.refresh')} onClick={refreshAll}>
          {loading ? <Spinner className="size-4" /> : <HugeiconsIcon icon={RefreshIcon} size={16} />}
        </Button>
        <AddDeviceDialog onRefresh={refreshAll} onCreateCloud={cloud.canCreate ? () => setCreatingCloud(true) : undefined} />
      </div>
    </header>
    <section aria-label={t('settings.remoteAccess.thisComputer')} className="space-y-3">
      <h3 className="text-xs font-medium text-muted-foreground">{t('settings.remoteAccess.thisComputer')}</h3>
      {!directoryReady && <p role="status" className="py-2 text-xs text-muted-foreground">{t('settings.devices.loading')}</p>}
      <div hidden={!directoryReady} className="rounded-lg bg-muted/35 px-4">
        {local && <div data-device-row="local" className="flex min-h-14 items-center gap-3 border-b border-border/60">
          <DevicePlatformIcon platform={local.platform || host.platform} className="text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium" title={local.target.name}>{local.target.name}</span>
          {actions(local)}
        </div>}
        <RemoteAccessSection refreshKey={refreshKey} onRead={markAccessReady} />
      </div>
    </section>
    <CloudComputersSection hidden={!localReady} state={cloud} creating={creatingCloud} onCreatingChange={setCreatingCloud} />
    {localReady && cloud.initialListPending && <p role="status" className="text-xs text-muted-foreground">{t('settings.devices.loading')}</p>}
    {localReady && !cloud.initialListPending && <section aria-label={t('settings.devices.otherDevices')} className="space-y-2">
      <h3 className="text-xs font-medium text-muted-foreground">{t('settings.devices.otherDevices')}</h3>
      {(loading || classifying) && <span role="status" className={visibleDirectory ? 'sr-only' : 'block py-2 text-xs text-muted-foreground'}>{t('settings.devices.loading')}</span>}
      {visibleDirectory?.supported && !devices.length && <p className="py-2 text-xs text-muted-foreground">{t('settings.devices.empty')}</p>}
      {devices.length > 0 && <ul className="divide-y divide-border/50">
        {devices.map(device => {
          const available = device.executionSupported && device.compatible && device.status === 'online' && device.accessState === 'enabled'
          const connecting = opening === device.target.machineId
          const update = runtimeUpdateFor(device)
          return <li key={device.target.machineId} data-device-row="remote" className="grid min-h-12 grid-cols-[20px_minmax(0,1fr)_7.5rem_32px] items-center gap-x-3 px-4 py-2 transition-colors hover:bg-muted/35 motion-reduce:transition-none max-sm:grid-cols-[20px_minmax(0,1fr)_auto_32px]">
            <DevicePlatformIcon platform={device.platform} className="text-muted-foreground max-sm:row-span-2" />
            <div className={`flex min-w-0 items-center gap-2 ${available ? 'max-sm:row-span-2' : 'max-sm:col-span-2'}`}>
              <span className="min-w-0 truncate text-sm font-medium" title={device.target.name}>{device.target.name}</span>
              {update && device.runtimeVersion && <RuntimeUpgradeGuide name={device.target.name} installed={device.runtimeVersion} version={update} />}
            </div>
            {available ? <Button variant="secondary" size="sm" disabled={opening !== null || !!classificationIssue} className="col-start-3 row-start-1 min-w-14 justify-self-start max-sm:row-span-2" aria-label={t('settings.devices.openNamed', { name: device.target.name })} onClick={() => { void open(device.target.machineId) }}>
              {connecting && <Spinner className="size-3" />}
              {t(connecting ? 'settings.devices.opening' : 'settings.devices.openAction')}
              {!connecting && <HugeiconsIcon icon={ArrowUpRight01Icon} size={14} className="size-3.5" aria-hidden="true" />}
            </Button> : <DeviceStatus device={device} indicator className="max-sm:col-start-2 max-sm:col-span-2 max-sm:row-start-2 max-sm:mt-0.5" />}
            <div className="col-start-4 row-start-1 max-sm:row-span-2">{actions(device)}</div>
          </li>
        })}
      </ul>}
      {failure && <p role="alert" className="py-3 text-sm text-destructive">{failureText(failure)}</p>}
      {classificationIssue && <p role="alert" className="py-3 text-sm text-destructive">{t(`settings.cloudComputers.errors.${classificationIssue.code}`, { defaultValue: t('settings.cloudComputers.errors.unavailable') })}</p>}
    </section>}
    {editing && <DeviceRenameDialog key={editing.machineId} target={editing} onSave={alias => rename(editing, alias)} onClose={() => setEditing(null)} />}
    {removing && <ResourceDialog title={t('settings.devices.removeTitle', { name: removing.target.name })} description={t('settings.devices.removeHint')} destructive className="sm:max-w-sm"
      submitLabel={t('settings.devices.removeAction')} busyLabel={t('settings.devices.removing')} successText={t('settings.devices.removed')}
      formatFailure={(error, translate) => {
        const reason = errorMessage(error)
        if (reason === 'permission_denied') return translate('settings.devices.removeDenied')
        if (reason === 'remote_access_unavailable' || reason === 'authorization_state_unavailable') return translate('settings.devices.removeUnconfirmed')
        return friendlyError(error, translate)
      }}
      valid={!removalUnavailable && devices.some(device => device.target.machineId === removing.target.machineId)}
      onSave={() => remove(removing.target)} onClose={() => setRemoving(null)}>
      {removing.deploymentMode && <p className="text-sm text-muted-foreground">{t(removing.deploymentMode === 'standalone' ? 'settings.devices.removeStandalone' : 'settings.devices.removeDesktop')}</p>}
    </ResourceDialog>}
  </div>
}

function DeviceRenameDialog({ target, onSave, onClose }: { target: DeviceTarget; onSave: (alias: string) => Promise<void>; onClose: () => void }) {
  const { t } = useTranslation()
  const id = useId()
  const [name, setName] = useState(target.name)
  const alias = name.trim()
  const valid = isDeviceAlias(alias)
  return <ResourceDialog title={t('settings.devices.rename')} className="sm:max-w-sm" successText={t('settings.devices.renamed')} onClose={onClose} valid={valid && alias !== target.name} onSave={() => onSave(alias)}
    formatFailure={(error, translate) => translate(errorMessage(error) === 'invalid_device_alias' ? 'settings.devices.invalidName' : 'settings.devices.renameFailed')}>
    <div className="space-y-2">
      <label className="text-sm font-medium" htmlFor={id}>{t('settings.devices.name')}</label>
      <Input id={id} dir="auto" value={name} autoFocus onFocus={event => event.currentTarget.select()} onChange={event => setName(event.target.value)} aria-invalid={!valid} aria-describedby={!valid ? `${id}-error` : undefined} />
      {!valid && <p id={`${id}-error`} className="text-sm text-destructive">{t('settings.devices.invalidName')}</p>}
    </div>
  </ResourceDialog>
}
