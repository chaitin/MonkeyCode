/**
 * [INPUT]: 依赖当前账号、宿主核验的安装入口与设备目录刷新动作。
 * [OUTPUT]: 提供安装与接入引导；下载状态绑定版本和摘要，返回或重试时清理旧流程状态。
 * [POS]: 应用级设备添加弹窗；安装发生在目标服务器，不模拟远端安装进度。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { RuntimeInstallAvailability } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { useAuth } from '@/entities/account/store'
import { host } from '@/services/host'
import { ConnectInstalledDevice } from './ConnectInstalledDevice'

export function AddDeviceDialog({ onRefresh }: { onRefresh(): void }) {
  const { t } = useTranslation()
  const account = useAuth(s => s.account)
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<'choose' | 'desktop' | 'linux'>('choose')
  const [availability, setAvailability] = useState<RuntimeInstallAvailability | null>(null)
  const [loading, setLoading] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [downloadedRelease, setDownloadedRelease] = useState<{ version: string; sha256: string } | null>(null)
  const downloaded = availability?.available === true && downloadedRelease?.version === availability.version && downloadedRelease.sha256 === availability.sha256
  const [copied, setCopied] = useState(false)
  const [failure, setFailure] = useState('')
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [])
  const changeOpen = (value: boolean) => {
    generation.current++
    setOpen(value); setKind('choose'); setAvailability(null); setFailure('')
    setLoading(false); setDownloading(false); setDownloadedRelease(null); setCopied(false)
  }
  const load = async () => {
    const current = ++generation.current
    setKind('linux'); setLoading(true); setFailure(''); setCopied(false); setAvailability(null)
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
      await navigator.clipboard.writeText(downloaded ? availability.localCommand : availability.command)
      if (generation.current === current) { setCopied(true); setFailure('') }
    } catch { if (generation.current === current) setFailure(t('settings.devices.install.copyFailed')) }
  }
  const download = async () => {
    if (!availability?.available) return
    const current = generation.current
    setDownloading(true); setFailure('')
    try {
      const result = await host.devices.downloadInstaller({ version: availability.version, sha256: availability.sha256 })
      if (generation.current === current && result.saved) { setDownloadedRelease({ version: availability.version, sha256: availability.sha256 }); setCopied(false) }
    } catch { if (generation.current === current) setFailure(t('settings.devices.install.downloadFailed')) }
    finally { if (generation.current === current) setDownloading(false) }
  }
  return <>
    <Button size="sm" onClick={() => changeOpen(true)}>{t('settings.devices.add')}</Button>
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('settings.devices.add')}</DialogTitle>
          <DialogDescription>{t('settings.devices.install.account', { name: account?.user?.name || account?.user?.id, server: account?.server.url })}</DialogDescription>
        </DialogHeader>
        {kind === 'choose' && <div className="grid gap-3 sm:grid-cols-2">
          <Button variant="outline" className="h-auto flex-col items-start gap-1 whitespace-normal p-4 text-left" onClick={() => setKind('desktop')}>
            <span>{t('settings.devices.install.desktop')}</span><span className="text-xs font-normal text-muted-foreground">{t('settings.devices.install.desktopDescription')}</span>
          </Button>
          <Button variant="outline" className="h-auto flex-col items-start gap-1 whitespace-normal p-4 text-left" onClick={() => { void load() }}>
            <span>{t('settings.devices.install.linux')}</span><span className="text-xs font-normal text-muted-foreground">{t('settings.devices.install.linuxDescription')}</span>
          </Button>
        </div>}
        {kind === 'desktop' && <p className="text-sm leading-relaxed">{t('settings.devices.install.desktopSteps')}</p>}
        {kind === 'linux' && <div className="space-y-4">
          {loading && <p role="status" className="text-sm text-muted-foreground">{t('settings.devices.install.checking')}</p>}
          {availability && !availability.available && <div className="space-y-3">
            <p role="status" className="text-sm text-muted-foreground">{t(`settings.devices.install.reasons.${availability.reason}`)}</p>
            <Button size="sm" variant="outline" onClick={() => { void load() }}>{t('settings.devices.install.retry')}</Button>
          </div>}
          {availability?.available && <>
            <p className="text-sm text-muted-foreground">Linux x64 · {availability.version}</p>
            <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed">
              <li>{t(downloaded ? 'settings.devices.install.transfer' : 'settings.devices.install.run')}</li>
              <li>{t('settings.devices.install.authorize')}</li>
              <li>{t('settings.devices.install.finish')}</li>
            </ol>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => { void copy() }}>{t(copied ? 'settings.devices.install.copied' : 'settings.devices.install.copy')}</Button>
              <Button size="sm" variant="outline" disabled={downloading} onClick={() => { void download() }}>{t(downloading ? 'settings.devices.install.downloading' : 'settings.devices.install.download')}</Button>
            </div>
            <details className="text-sm text-muted-foreground"><summary className="cursor-pointer">{t('settings.devices.install.showCommand')}</summary><pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">{downloaded ? availability.localCommand : availability.command}</pre></details>
          </>}
          <ConnectInstalledDevice onConnected={() => { changeOpen(false); onRefresh() }} />
        </div>}
        {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
        <DialogFooter>
          {kind !== 'choose' && <Button variant="ghost" onClick={() => changeOpen(true)}>{t('settings.devices.install.back')}</Button>}
          {kind !== 'choose' && <Button variant="outline" onClick={() => { changeOpen(false); onRefresh() }}>{t('settings.devices.install.refresh')}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
