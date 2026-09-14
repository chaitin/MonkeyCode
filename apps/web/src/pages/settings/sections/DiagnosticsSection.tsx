import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, Copy01Icon, RefreshIcon } from '@hugeicons/core-free-icons'
import { toast } from 'sonner'
import type { Diagnostics } from '@monkeyai/host-bridge'
import { Alert, AlertDescription } from '@monkeyai/ui/components/alert'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useSessions } from '@/features/sessions/store'
import { useSettings } from '@/features/settings/store'
import { host } from '@/services/host'
import { PathRow } from '../shared'
import { errorMessage } from '@/shared/errors'
import { notifyError } from '@/shared/notify-error'

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

function StatusRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:gap-6">
      <dt className="w-28 shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 text-sm">{children}</dd>
    </div>
  )
}

export function DiagnosticsSection() {
  const { t } = useTranslation()
  const ready = useSessions((s) => s.ready)
  const status = useSettings((s) => s.status)
  const sync = useSettings((s) => s.config?.models.status ?? null)
  const error = useSettings((s) => s.error)
  const load = useSettings((s) => s.load)
  const restart = useSettings((s) => s.restartEngine)
  const [info, setInfo] = useState<Diagnostics | null>(null)
  const [infoError, setInfoError] = useState<string | null>(null)
  const [action, setAction] = useState<'refresh' | 'restart' | null>(null)

  useEffect(() => {
    let active = true
    void host
      .getDiagnostics()
      .then((value) => {
        if (active) {
          setInfo(value)
          setInfoError(null)
        }
      })
      .catch((err) => {
        if (active) setInfoError(errorMessage(err))
      })
    if (ready) void load()
    return () => {
      active = false
    }
  }, [ready, load])

  const refresh = async () => {
    setAction('refresh')
    try {
      const [value] = await Promise.all([host.getDiagnostics(), ready ? load() : Promise.resolve()])
      setInfo(value)
      setInfoError(null)
    } catch (err) {
      setInfoError(errorMessage(err))
    } finally {
      setAction(null)
    }
  }
  const restartEngine = async () => {
    setAction('restart')
    try {
      await restart()
      setInfo(await host.getDiagnostics())
      setInfoError(null)
      toast.success(t('settings.restart.done'))
    } catch (err) {
      toast.error(/sessions_running/.test((err as Error).message) ? t('settings.restart.blocked') : errorMessage(err))
    } finally {
      setAction(null)
    }
  }
  const openLogs = async () => {
    try {
      await host.openLogsDirectory()
    } catch (err) {
      notifyError(err, t('settings.diagnostics.openLogsFailed'))
    }
  }
  const copy = async () => {
    const lines = [
      `MonkeyAI ${info?.version ?? '-'}`,
      `platform ${host.platform}`,
      `electron ${info?.electron ?? '-'} · chrome ${info?.chrome ?? '-'} · node ${info?.node ?? '-'}`,
      `runtime ${info?.runtime ?? '-'}`,
      `server ${status?.serverUrl ?? '-'}`,
      `engine ${status?.engine ? `${status.engine.name} ${status.engine.version} (protocol ${status.engine.protocolVersion})` : 'not running'}`,
      `team config ${sync ? `${sync.state} ${sync.version ?? ''} fetched ${sync.fetchedAt ?? '-'} (${sync.error ?? 'ok'})` : 'none'}`,
      `engine bin ${status?.engineBin ?? '-'}`,
      `engine data ${status?.engineDir ?? '-'}`,
      `profile ${status?.profileDir ?? '-'}`,
      `userData ${info?.userDataDir ?? '-'}`,
      `logs ${info?.logsDirectory || '-'}`,
    ]
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      toast.success(t('settings.diagnostics.copied'))
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }
  const errors = [...new Set([error, infoError, sync?.error].filter(Boolean))]
  const versions = [
    [t('settings.diagnostics.version'), info?.version],
    [t('settings.diagnostics.platform'), host.platform],
    ['Electron', info?.electron],
    ['Chrome', info?.chrome],
    ['Node', info?.node],
    [t('settings.diagnostics.protocol'), status?.engine?.protocolVersion],
  ]

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-sm text-sm leading-relaxed text-muted-foreground">{t('settings.diagnostics.hint')}</p>
        <div className="flex shrink-0 gap-1">
          <Button size="sm" variant="ghost" disabled={action !== null} onClick={() => void refresh()}>
            {action === 'refresh' ? <Spinner /> : <HugeiconsIcon icon={RefreshIcon} size={14} />}
            {t('settings.diagnostics.refresh')}
          </Button>
          <Button size="sm" variant="ghost" disabled={!info && !status} onClick={() => void copy()}>
            <HugeiconsIcon icon={Copy01Icon} size={14} />
            {t('settings.diagnostics.copy')}
          </Button>
        </div>
      </div>

      <section className="overflow-hidden rounded-xl border">
        <div className="flex items-center justify-between gap-3 border-b bg-muted/20 px-4 py-3">
          <h3 className="text-sm font-medium">{t('settings.diagnostics.overview')}</h3>
          <Badge variant="outline" className="gap-1.5 bg-background font-normal">
            <span className={`size-1.5 rounded-full ${info?.runtime === 'ready' ? 'bg-emerald-500' : 'bg-muted-foreground/50'}`} />
            {info ? t(`settings.diagnostics.status.${info.runtime}`) : t('settings.common.loading')}
          </Badge>
        </div>
        <dl className="divide-y px-4">
          <StatusRow label={t('settings.diagnostics.engine')}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{status?.engine ? `${status.engine.name} ${status.engine.version}` : t('settings.diagnostics.notRunning')}</span>
              <Button size="sm" variant="outline" disabled={!ready || action !== null} onClick={() => void restartEngine()}>
                {action === 'restart' && <Spinner />}
                {t(action === 'restart' ? 'settings.restart.busy' : 'settings.diagnostics.restart')}
              </Button>
            </div>
          </StatusRow>
          <StatusRow label={t('settings.diagnostics.server')}>
            <span className="break-all">{status?.serverUrl ?? '-'}</span>
          </StatusRow>
          <StatusRow label={t('settings.diagnostics.teamConfig')}>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span>{sync ? t(`settings.models.syncState.${sync.state}`) : t('settings.diagnostics.noTeam')}</span>
              {sync?.fetchedAt && (
                <time dateTime={sync.fetchedAt} className="text-xs text-muted-foreground">
                  {new Date(sync.fetchedAt).toLocaleString()}
                </time>
              )}
            </div>
          </StatusRow>
          <StatusRow label={t('settings.diagnostics.logs')}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{info?.logsDirectory ? t('settings.diagnostics.logSize', { size: formatBytes(info.logFileSize) }) : '-'}</span>
              <Button size="sm" variant="outline" disabled={!info?.logsDirectory} onClick={() => void openLogs()}>
                {t('settings.diagnostics.openLogs')}
              </Button>
            </div>
          </StatusRow>
        </dl>
      </section>

      {errors.length > 0 && (
        <Alert variant="destructive">
          <AlertDescription className="break-words">
            {errors.map((message) => (
              <p key={message}>{message}</p>
            ))}
          </AlertDescription>
        </Alert>
      )}

      <details className="group rounded-xl border">
        <summary className="flex cursor-pointer list-none items-center gap-3 rounded-xl px-4 py-3 outline-none hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <HugeiconsIcon icon={ArrowRight01Icon} size={14} className="shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
          <span className="text-sm font-medium">{t('settings.diagnostics.details')}</span>
          <span className="ml-auto text-xs text-muted-foreground">{t('settings.diagnostics.detailsHint')}</span>
        </summary>
        <div className="space-y-5 border-t p-4">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
            {versions.map(([label, value]) => (
              <div key={label} className="min-w-0 space-y-1">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="break-all font-mono text-xs">{value || '-'}</dd>
              </div>
            ))}
          </dl>
          <div className="space-y-2 border-t pt-4">
            <PathRow label={t('settings.diagnostics.profileDir')} path={status?.profileDir ?? ''} />
            <PathRow label={t('settings.diagnostics.userDataDir')} path={info?.userDataDir ?? ''} />
            <PathRow label={t('settings.diagnostics.logsDir')} path={info?.logsDirectory ?? ''} />
            <PathRow label={t('settings.diagnostics.engineDir')} path={status?.engineDir ?? ''} />
            <PathRow label={t('settings.diagnostics.engineBin')} path={status?.engineBin ?? ''} />
          </div>
        </div>
      </details>
    </div>
  )
}
