/**
 * [INPUT]: 依赖账号 store、宿主发行核验、共享弹窗与按钮，以及 Hugeicons 导航图标。
 * [OUTPUT]: 按运行方式接入设备，下载后复制宿主按实际文件名生成的命令；迟到结果不进入新流程。
 * [POS]: 应用级设备添加弹窗；每页只承担一个步骤，返回时作废旧下载与查询结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { RuntimeInstallAvailability } from '@monkeyai/host-bridge'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, ComputerIcon, ServerStack01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { useAuth } from '@/entities/account/store'
import { host } from '@/services/host'
import { ConnectInstalledDevice } from './ConnectInstalledDevice'

export function AddDeviceDialog({ onRefresh }: { onRefresh(): void }) {
  const { t } = useTranslation()
  const account = useAuth(s => s.account)
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<'choose' | 'desktop' | 'standalone' | 'existing'>('choose')
  const [availability, setAvailability] = useState<RuntimeInstallAvailability | null>(null)
  const [loading, setLoading] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [downloadedRelease, setDownloadedRelease] = useState<{ version: string; sha256: string; localCommand: string } | null>(null)
  const downloaded = availability?.available === true && downloadedRelease?.version === availability.version && downloadedRelease.sha256 === availability.sha256
  const installationCommand = downloaded && downloadedRelease ? downloadedRelease.localCommand : availability?.available ? availability.command : ''
  const [copied, setCopied] = useState(false)
  const [failure, setFailure] = useState('')
  const generation = useRef(0)
  const title = { choose: 'settings.devices.add', desktop: 'settings.devices.install.desktopTitle', standalone: 'settings.devices.install.standaloneTitle', existing: 'settings.devices.install.connectInstalled' }[kind]
  const showAccount = kind === 'desktop' || kind === 'existing' || availability?.available === true
  const canRetry = availability?.available === false
    ? ['network_error', 'invalid_release', 'release_expired'].includes(availability.reason)
    : !availability && Boolean(failure)
  useEffect(() => () => { generation.current++ }, [])
  const changeOpen = (value: boolean) => {
    generation.current++
    setOpen(value); setKind('choose'); setAvailability(null); setFailure('')
    setLoading(false); setDownloading(false); setDownloadedRelease(null); setCopied(false)
  }
  const load = async () => {
    const current = ++generation.current
    setKind('standalone'); setLoading(true); setFailure(''); setCopied(false); setAvailability(null)
    setDownloading(false); setDownloadedRelease(null)
    try {
      const result = await host.devices.installation()
      if (generation.current === current) setAvailability(result)
    } catch { if (generation.current === current) setFailure(t('settings.devices.install.failed')) }
    finally { if (generation.current === current) setLoading(false) }
  }
  const copy = async () => {
    if (!availability?.available) return
    const current = generation.current
    try {
      await navigator.clipboard.writeText(installationCommand)
      if (generation.current === current) { setCopied(true); setFailure('') }
    } catch { if (generation.current === current) setFailure(t('settings.devices.install.copyFailed')) }
  }
  const download = async () => {
    if (!availability?.available) return
    const current = generation.current
    setDownloading(true); setFailure('')
    try {
      const result = await host.devices.downloadInstaller({ version: availability.version, sha256: availability.sha256 })
      if (generation.current === current && result.saved) { setDownloadedRelease({ version: availability.version, sha256: availability.sha256, localCommand: result.localCommand }); setCopied(false) }
    } catch { if (generation.current === current) setFailure(t('settings.devices.install.downloadFailed')) }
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
          <Button variant="outline" className="h-auto min-h-14 w-full justify-start gap-3 px-4 py-3" onClick={() => setKind('desktop')}>
            <HugeiconsIcon icon={ComputerIcon} className="size-5 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 whitespace-normal text-left">{t('settings.devices.install.desktop')}</span>
            <HugeiconsIcon icon={ArrowRight01Icon} className="ml-auto text-muted-foreground" aria-hidden="true" />
          </Button>
          <Button variant="outline" className="h-auto min-h-14 w-full justify-start gap-3 px-4 py-3" onClick={() => { void load() }}>
            <HugeiconsIcon icon={ServerStack01Icon} className="size-5 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 whitespace-normal text-left">{t('settings.devices.install.standalone')}</span>
            <HugeiconsIcon icon={ArrowRight01Icon} className="ml-auto text-muted-foreground" aria-hidden="true" />
          </Button>
          <Button variant="ghost" className="mt-2 w-full font-normal text-muted-foreground" onClick={() => setKind('existing')}>{t('settings.devices.install.connectInstalled')}</Button>
        </div>}
        {kind === 'desktop' && <p className="text-sm leading-relaxed">{t('settings.devices.install.desktopSteps')}</p>}
        {kind === 'standalone' && <div className="space-y-4">
          {loading && <p role="status" className="text-sm text-muted-foreground">{t('settings.devices.install.checking')}</p>}
          {availability && !availability.available && <p role="status" className="py-3 text-sm leading-relaxed text-muted-foreground">{t(`settings.devices.install.reasons.${availability.reason}`)}</p>}
          {availability?.available && <>
            <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed">
              <li>{t(downloaded ? 'settings.devices.install.transfer' : 'settings.devices.install.run')}</li>
              <li>{t('settings.devices.install.authorize')}</li>
              <li>{t('settings.devices.install.finish')}</li>
            </ol>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => { void copy() }}>{t(copied ? 'settings.devices.install.copied' : 'settings.devices.install.copy')}</Button>
              <Button size="sm" variant="outline" disabled={downloading} onClick={() => { void download() }}>{t(downloading ? 'settings.devices.install.downloading' : 'settings.devices.install.download')}</Button>
            </div>
            <details className="text-sm text-muted-foreground"><summary className="cursor-pointer">{t('settings.devices.install.showCommand')}</summary><pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">{installationCommand}</pre></details>
          </>}
        </div>}
        {kind === 'existing' && <ConnectInstalledDevice onConnected={viewDevices} onBack={() => changeOpen(true)} />}
        {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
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
