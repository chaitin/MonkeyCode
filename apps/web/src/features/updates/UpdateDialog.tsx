/**
 * [INPUT]: 依赖当前服务器品牌、宿主更新状态与安装策略、窗口语言、共享字节格式和发行日志渲染。
 * [OUTPUT]: 导出 UpdateDialog，展示检查、下载、安装及日志，并保存跳过与提醒偏好；安装复检与调度期间禁止关闭和重复操作。
 * [POS]: 全局更新弹窗；边缘样式沿用公共弹窗主题，手动入口和宿主提醒共用，更新状态不写入设置路由。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import type { ReleaseNote } from '@monkeyai/host-bridge'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { BrandLogo } from '@/entities/branding/BrandLogo'
import { useBranding } from '@/entities/branding/useBranding'
import { host } from '@/services/host'
import { Markdown } from '@/shared/markdown/Markdown'
import { useUpdateStatus } from './useUpdateStatus'
import { useUpdateDialog } from './dialog-store'
import { AutoDownloadOption } from './AutoDownloadOption'
import { unavailableMessage } from './unavailable'
import './update-dialog.css'
import { errorMessage, friendlyError } from '@/shared/errors'
import { formatBytes } from '@/shared/bytes'

export function UpdateDialog() {
  const { t, i18n } = useTranslation()
  const { productName } = useBranding()
  const { status, check } = useUpdateStatus()
  const { open, mode, show, close } = useUpdateDialog()
  const notesOnly = mode !== 'update'
  const [history, setHistory] = useState<ReleaseNote[] | null>(null)
  const [currentVersion, setCurrentVersion] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const choosing = useRef(false)
  const notified = useRef(0)
  const primary = useRef<HTMLButtonElement>(null)
  const content = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let active = true
    void host.getAppInfo().then(info => { if (active) setCurrentVersion(info.version) }).catch(() => {})
    return () => { active = false }
  }, [])
  useEffect(() => {
    if (status.prompt && status.promptId && status.promptId > notified.current) {
      notified.current = status.promptId
      show()
    }
  }, [status.prompt, status.promptId, show])
  useEffect(() => { setError('') }, [open, status.version])
  useEffect(() => {
    if (!open || mode !== 'history') return
    let active = true
    setHistory(null)
    void host.getReleaseHistory().then(notes => { if (active) setHistory(notes) })
      .catch(error => { if (active) { setHistory([]); setError(errorMessage(error)) } })
    return () => { active = false }
  }, [open, mode])

  const installing = !notesOnly && (status.state === 'installing' || Boolean(status.installPending))
  const canDownload = !notesOnly && !installing && status.canDownload && Boolean(status.version)
  const ready = !notesOnly && !installing && status.state === 'downloaded'
  const downloading = !notesOnly && !installing && status.state === 'downloading'
  const checking = !notesOnly && !installing && ['idle', 'checking'].includes(status.state)
  useEffect(() => {
    // 操作按钮即将消失或禁用，焦点留在当前弹窗，避免 Escape 落到下层设置。
    if (open && installing) content.current?.focus({ preventScroll: true })
  }, [open, installing])
  const hasRelease = mode === 'history' || (Boolean(status.version) && (notesOnly || canDownload || ready || downloading))
  const notes = mode === 'history' ? history && formatReleaseNotes(history) : status.releaseNotes
  const title = mode === 'history' ? t('settings.updates.historyTitle')
    : notesOnly ? t('settings.updates.recentNotes')
    : checking ? t('settings.updates.checking')
    : installing ? t('settings.updates.installing')
    : downloading ? t('settings.updates.downloadTitle')
    : ready ? t('settings.updates.readyTitle')
    : status.state === 'error' ? t('settings.updates.errorTitle')
    : canDownload ? t('settings.updates.availableTitle', { productName })
    : status.state === 'none' ? t('settings.updates.latest')
    : t('settings.updates.unavailableTitle')

  // 等主进程写入成功再关闭；写入失败时保留弹窗，让用户重试。
  const choose = async (action: () => Promise<unknown>) => {
    if (choosing.current) return
    choosing.current = true
    setBusy(true)
    setError('')
    try { await action(); close() } catch (error) { setError(errorMessage(error)) }
    finally { choosing.current = false; setBusy(false) }
  }
  const dismiss = () => {
    if (choosing.current || installing) return
    if ((canDownload || ready) && status.version) void choose(() => host.remindUpdateLater(status.version!))
    else close()
  }
  const download = () => {
    if (!status.version) return
    setError('')
    void host.downloadUpdate(status.version).catch(error => setError(errorMessage(error)))
  }
  const install = () => {
    setError('')
    void host.installUpdate().catch(error => setError(errorMessage(error)))
  }
  const description = hasRelease && !notesOnly
    ? t('settings.updates.versionChange', { current: currentVersion || '—', version: status.version })
    : t('settings.updates.currentVersion', { version: currentVersion || '—' })
  const percent = Math.round(status.progress?.percent ?? 0)
  const percentLabel = (percent / 100).toLocaleString(i18n.language, { style: 'percent' })
  const unavailable = notesOnly ? undefined : unavailableMessage(status, host.platform)
  const progress = status.progress
  const installLabel = t('settings.updates.install')

  return (
    <Dialog open={open} onOpenChange={(next, event) => {
      if (choosing.current || installing) event.cancel()
      else if (!next) dismiss()
    }}>
      <DialogContent ref={content} showCloseButton={false} initialFocus={primary} className="update-dialog flex flex-col gap-0 overflow-hidden p-0 sm:max-w-[540px]">
        <div className="flex shrink-0 items-center gap-4 px-6 pt-6 pb-5">
          <BrandLogo alt="" className="size-14 shrink-0 rounded-xl" />
          <div className="min-w-0 space-y-1.5">
            <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
            <DialogDescription className="text-xs">{hasRelease && !notesOnly ? <bdi dir="ltr">{description}</bdi> : description}</DialogDescription>
          </div>
        </div>

        {hasRelease && (
          <section className="mx-6 mb-5 flex min-h-0 flex-col overflow-hidden rounded-lg border bg-muted/20" aria-label={t(notesOnly ? 'settings.updates.changelog' : 'settings.updates.whatsNew')}>
            <div className="shrink-0 border-b px-4 py-2.5 text-xs font-medium text-muted-foreground">{t(notesOnly ? 'settings.updates.changelog' : 'settings.updates.whatsNew')}</div>
            <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-3 [scrollbar-gutter:stable] sm:max-h-[280px]">
              {mode === 'history' && !history
                ? <div className="flex items-center gap-2 py-2 text-sm text-muted-foreground" role="status"><Spinner />{t('settings.updates.loadingHistory')}</div>
                : notes
                  ? <Markdown text={notes} className="update-release-notes" />
                  : <p className="py-2 text-sm text-muted-foreground">{t(mode === 'history' ? 'settings.updates.noHistory' : 'settings.updates.noReleaseNotes')}</p>}
            </div>
          </section>
        )}

        {checking && <div className="flex items-center gap-2 px-6 pb-5 text-sm text-muted-foreground" role="status"><Spinner />{t('settings.updates.checkingHint')}</div>}
        {unavailable && (
          <p className="px-6 pb-5 text-sm text-muted-foreground">{t(unavailable)}</p>
        )}
        {!notesOnly && status.state === 'none' && <p className="px-6 pb-5 text-sm text-muted-foreground">{t('settings.updates.latestHint', { productName })}</p>}

        {downloading && (
          <div className="space-y-2 px-6 pb-5">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              {progress?.total ? <span dir="ltr"><bdi>{formatBytes(progress.transferred, i18n.language)}</bdi> / <bdi>{formatBytes(progress.total, i18n.language)}</bdi></span> : <span>{t('settings.updates.preparing')}</span>}
              <bdi className="tabular-nums">{percentLabel}</bdi>
            </div>
            <progress aria-label={t('settings.updates.progress')} aria-valuetext={percentLabel} className="update-progress h-1.5 w-full" max={100} value={percent} />
            <p className="text-xs text-muted-foreground">{t('settings.updates.backgroundHint')}</p>
          </div>
        )}
        {ready && <p className="px-6 pb-5 text-sm text-muted-foreground">{status.installOnQuit
          ? t('settings.updates.readyOnQuitHint', { productName })
          : t('settings.updates.readyHint', { action: installLabel })}</p>}
        {ready && status.requiresElevation && <p className="px-6 pb-4 text-xs text-muted-foreground">{t('settings.updates.elevation')}</p>}
        {canDownload && <div className="px-6 pb-5"><AutoDownloadOption enabled={status.autoDownload ?? false} disabled={busy} onError={setError} /></div>}
        {(error || (!notesOnly && status.state === 'error')) && (
          <p role="alert" className="max-h-24 overflow-y-auto px-6 pb-4 text-sm break-words text-destructive">{error ? friendlyError(error, t) : status.message ? t('settings.updates.error', { message: friendlyError(status.message, t) }) : t('settings.updates.errorTitle')}</p>
        )}
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-muted/20 px-6 py-4">
          {canDownload ? (
            <>
              <Button variant="ghost" size="sm" className="me-auto text-muted-foreground" disabled={busy} onClick={() => void choose(() => host.skipUpdate(status.version!))}>{t('settings.updates.skip')}</Button>
              <Button variant="outline" size="sm" disabled={busy} title={t('settings.updates.remindHint')} onClick={dismiss}>{t('settings.updates.remind')}</Button>
              <Button ref={primary} size="sm" disabled={busy} onClick={download}>{t(status.state === 'error' ? 'settings.updates.retryDownload' : 'settings.updates.download')}</Button>
            </>
          ) : ready ? (
            <>
              <Button variant="outline" size="sm" disabled={busy} onClick={dismiss}>{t('settings.updates.installLater')}</Button>
              <Button ref={primary} size="sm" disabled={busy} onClick={install}>{installLabel}</Button>
            </>
          ) : !notesOnly && !installing && status.state === 'error' ? (
            <>
              <Button variant="outline" size="sm" onClick={dismiss}>{t('settings.updates.close')}</Button>
              <Button ref={primary} size="sm" onClick={() => { setError(''); void check() }}>{t('settings.updates.retry')}</Button>
            </>
          ) : (
            <Button ref={primary} variant={checking ? 'outline' : 'default'} size="sm" disabled={installing} onClick={dismiss}>
              {t(downloading ? 'settings.updates.background' : checking ? 'settings.updates.cancel' : 'settings.updates.done')}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function formatReleaseNotes(notes: ReleaseNote[]) {
  return notes.map(({ version, note }) => `## ${version}\n\n${note}`).join('\n\n---\n\n')
}
