/**
 * [INPUT]: 依赖账号、宿主发行核验、云电脑可用时的创建回调、共享弹窗与导航图标。
 * [OUTPUT]: 接入自有设备或转交云电脑申请；按 Linux 架构隔离下载结果，说明首次安装选用的任务账号。切换语言保留原始命令、所选架构和失败原因。
 * [POS]: 应用级设备添加弹窗；每页只承担一个步骤，返回时作废旧下载与查询结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { RuntimeInstallArch, RuntimeInstallAvailability } from '@monkeyai/host-bridge'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, ComputerIcon, MonitorCloudIcon, ServerStack01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { useAuth } from '@/entities/account/store'
import { host } from '@/services/host'
import { ConnectInstalledDevice } from './ConnectInstalledDevice'

export function AddDeviceDialog({ onRefresh, onCreateCloud }: { onRefresh(): void; onCreateCloud?: () => void }) {
  const { t } = useTranslation()
  const account = useAuth(s => s.account)
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<'choose' | 'desktop' | 'standalone' | 'existing'>('choose')
  const [availability, setAvailability] = useState<RuntimeInstallAvailability | null>(null)
  const [arch, setArch] = useState<RuntimeInstallArch>('x64')
  const [loading, setLoading] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [downloadedRelease, setDownloadedRelease] = useState<{ arch: RuntimeInstallArch; version: string; sha256: string; localCommand: string } | null>(null)
  const downloaded = availability?.available === true && downloadedRelease?.arch === availability.arch && downloadedRelease.version === availability.version && downloadedRelease.sha256 === availability.sha256
  const installationCommand = downloaded && downloadedRelease ? downloadedRelease.localCommand : availability?.available ? availability.command : ''
  const [copied, setCopied] = useState(false)
  const [failureKey, setFailureKey] = useState('')
  const generation = useRef(0)
  const title = { choose: 'settings.devices.add', desktop: 'settings.devices.install.desktopTitle', standalone: 'settings.devices.install.standaloneTitle', existing: 'settings.devices.install.connectInstalled' }[kind]
  const showAccount = kind === 'desktop' || kind === 'existing' || availability?.available === true
  const canRetry = availability?.available === false
    ? ['network_error', 'invalid_release', 'release_expired'].includes(availability.reason)
    : !availability && Boolean(failureKey)
  useEffect(() => () => { generation.current++ }, [])
  const changeOpen = (value: boolean) => {
    generation.current++
    setOpen(value); setKind('choose'); setAvailability(null); setFailureKey('')
    setLoading(false); setDownloading(false); setDownloadedRelease(null); setCopied(false)
  }
  const load = async (targetArch: RuntimeInstallArch = arch) => {
    const current = ++generation.current
    setArch(targetArch)
    setKind('standalone'); setLoading(true); setFailureKey(''); setCopied(false); setAvailability(null)
    setDownloading(false); setDownloadedRelease(null)
    try {
      const result = await host.devices.installation(targetArch)
      if (generation.current === current) setAvailability(result)
    } catch { if (generation.current === current) setFailureKey('settings.devices.install.failed') }
    finally { if (generation.current === current) setLoading(false) }
  }
  const copy = async () => {
    if (!availability?.available) return
    const current = generation.current
    try {
      await navigator.clipboard.writeText(installationCommand)
      if (generation.current === current) { setCopied(true); setFailureKey('') }
    } catch { if (generation.current === current) setFailureKey('settings.devices.install.copyFailed') }
  }
  const download = async () => {
    if (!availability?.available) return
    const current = generation.current
    setDownloading(true); setFailureKey('')
    try {
      const result = await host.devices.downloadInstaller({ arch: availability.arch, version: availability.version, sha256: availability.sha256 })
      if (generation.current === current && result.saved) { setDownloadedRelease({ arch: availability.arch, version: availability.version, sha256: availability.sha256, localCommand: result.localCommand }); setCopied(false) }
    } catch { if (generation.current === current) setFailureKey('settings.devices.install.downloadFailed') }
    finally { if (generation.current === current) setDownloading(false) }
  }
  const viewDevices = () => { changeOpen(false); onRefresh() }
  return <>
    <Button size="sm" onClick={() => changeOpen(true)}>{t('settings.devices.add')}</Button>
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className={availability?.available ? 'sm:max-w-lg' : 'sm:max-w-md'}>
        <DialogHeader>
          <DialogTitle>{t(title)}</DialogTitle>
          <DialogDescription className={showAccount ? 'truncate text-xs' : 'sr-only'} title={account?.server.url}>{t('settings.devices.install.account', { name: account?.user?.name || account?.user?.id, server: account?.server.url.replace(/^https?:\/\//, '').replace(/\/$/, '') })}</DialogDescription>
        </DialogHeader>
        {kind === 'choose' && <div className="space-y-2">
          {onCreateCloud && <Button variant="outline" className="h-auto min-h-14 w-full justify-start gap-3 px-4 py-3" onClick={() => { changeOpen(false); onCreateCloud() }}>
            <HugeiconsIcon icon={MonitorCloudIcon} className="size-5 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 whitespace-normal text-start">{t('settings.cloudComputers.create')}</span>
            <HugeiconsIcon icon={ArrowRight01Icon} className="ms-auto text-muted-foreground rtl:rotate-180" aria-hidden="true" />
          </Button>}
          <Button variant="outline" className="h-auto min-h-14 w-full justify-start gap-3 px-4 py-3" onClick={() => setKind('desktop')}>
            <HugeiconsIcon icon={ComputerIcon} className="size-5 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 whitespace-normal text-start">{t('settings.devices.install.desktop')}</span>
            <HugeiconsIcon icon={ArrowRight01Icon} className="ms-auto text-muted-foreground rtl:rotate-180" aria-hidden="true" />
          </Button>
          <Button variant="outline" className="h-auto min-h-14 w-full justify-start gap-3 px-4 py-3" onClick={() => { void load() }}>
            <HugeiconsIcon icon={ServerStack01Icon} className="size-5 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 whitespace-normal text-start">{t('settings.devices.install.standalone')}</span>
            <HugeiconsIcon icon={ArrowRight01Icon} className="ms-auto text-muted-foreground rtl:rotate-180" aria-hidden="true" />
          </Button>
          <Button variant="ghost" className="mt-2 w-full font-normal text-muted-foreground" onClick={() => setKind('existing')}>{t('settings.devices.install.connectInstalled')}</Button>
        </div>}
        {kind === 'desktop' && <p className="text-sm leading-relaxed">{t('settings.devices.install.desktopSteps')}</p>}
        {kind === 'standalone' && <div className="space-y-4">
          <div role="group" aria-label={t('settings.devices.install.architecture')} className="space-y-2">
            <p className="text-sm text-muted-foreground">{t('settings.devices.install.architecture')}</p>
            <div className="flex gap-2">
              {(['x64', 'arm64'] as const).map(value => <Button key={value} size="sm" variant={arch === value ? 'default' : 'outline'} aria-pressed={arch === value} disabled={downloading} onClick={() => { if (arch !== value) void load(value) }}>Linux {value === 'arm64' ? 'ARM64' : 'x64'}</Button>)}
            </div>
          </div>
          {loading && <p role="status" className="text-sm text-muted-foreground">{t('settings.devices.install.checking')}</p>}
          {availability && !availability.available && <p role="status" className="py-3 text-sm leading-relaxed text-muted-foreground">{t(`settings.devices.install.reasons.${availability.reason}`)}</p>}
          {availability?.available && <>
            <ol className="list-decimal space-y-2 ps-5 text-sm leading-relaxed">
              <li>
                <span>{t(downloaded ? 'settings.devices.install.transfer' : 'settings.devices.install.run', { arch: availability.arch === 'arm64' ? 'ARM64' : 'x64' })}</span>
                <span className="block text-muted-foreground">{t('settings.devices.install.runAs')}</span>
              </li>
              <li>{t('settings.devices.install.authorize')}</li>
              <li>{t('settings.devices.install.finish')}</li>
            </ol>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => { void copy() }}>{t(copied ? 'settings.devices.install.copied' : 'settings.devices.install.copy')}</Button>
              <Button size="sm" variant="outline" disabled={downloading} onClick={() => { void download() }}>{t(downloading ? 'settings.devices.install.downloading' : 'settings.devices.install.download')}</Button>
            </div>
            <details className="text-sm text-muted-foreground"><summary className="cursor-pointer">{t('settings.devices.install.showCommand')}</summary><pre dir="ltr" className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">{installationCommand}</pre></details>
          </>}
        </div>}
        {kind === 'existing' && <ConnectInstalledDevice onConnected={viewDevices} onBack={() => changeOpen(true)} />}
        {failureKey && <p role="alert" className="text-sm text-destructive">{t(failureKey)}</p>}
        {(kind === 'desktop' || kind === 'standalone') && <DialogFooter className="sm:justify-between">
          <Button variant="ghost" onClick={() => changeOpen(true)}>{t('settings.devices.install.back')}</Button>
          {canRetry && !loading
            ? <Button onClick={() => { void load() }}>{t('settings.devices.install.retry')}</Button>
            : !loading && <Button variant={availability?.available ? 'outline' : 'default'} onClick={viewDevices}>{t('settings.devices.install.viewDevices')}</Button>}
        </DialogFooter>}
      </DialogContent>
    </Dialog>
  </>
}
