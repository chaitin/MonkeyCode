/**
 * [INPUT]: 依赖宿主诊断接口、会话连接状态和设置投影。
 * [OUTPUT]: 提供 DiagnosticsSection，进入或刷新诊断页时读取本机运行状态，宿主信息与运行时错误独立展示。
 * [POS]: 设置页的诊断分区；展开环境信息即可切换请求日志、查看版本和定位目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, Copy01Icon, RefreshIcon } from '@hugeicons/core-free-icons'
import { toast } from 'sonner'
import type { Diagnostics } from '@monkeyai/host-bridge'
import { Alert, AlertDescription } from '@monkeyai/ui/components/alert'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Switch } from '@monkeyai/ui/components/switch'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useSessions } from '@/features/sessions/store'
import { useSettings } from '@/features/settings/store'
import { host } from '@/services/host'
import { PathRow } from '../shared'
import { errorMessage } from '@/shared/errors'

function StatusRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:gap-6">
      <dt className="w-28 shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 text-sm select-text">{children}</dd>
    </div>
  )
}

export function DiagnosticsSection() {
  const { t, i18n } = useTranslation()
  const ready = useSessions((s) => s.ready)
  const status = useSettings((s) => s.status)
  const sync = useSettings((s) => s.config?.models.status ?? null)
  const error = useSettings((s) => s.error)
  const load = useSettings((s) => s.load)
  const loadStatus = useSettings(s => s.loadStatus)
  const setRequestLogging = useSettings(s => s.setRequestLogging)
  const restart = useSettings((s) => s.restartEngine)
  const [info, setInfo] = useState<Diagnostics | null>(null)
  const [infoError, setInfoError] = useState<string | null>(null)
  const [action, setAction] = useState<'refresh' | 'restart' | 'logging' | null>(null)

  const loadEnvironment = useCallback(async (active: () => boolean = () => true) => {
    const info = host.getDiagnostics().then(value => { if (active()) setInfo(value) })
    const results = await Promise.allSettled([info, ready ? loadStatus() : undefined])
    if (active()) setInfoError(results.flatMap(result => result.status === 'rejected' ? [errorMessage(result.reason)] : []).join('\n') || null)
  }, [ready, loadStatus])

  useEffect(() => {
    let active = true
    void loadEnvironment(() => active)
    if (ready) void load()
    return () => { active = false }
  }, [ready, load, loadEnvironment])

  const refresh = async () => {
    setAction('refresh')
    try {
      await Promise.all([loadEnvironment(), ready ? load() : undefined])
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
  const toggleLogging = async (enabled: boolean) => {
    setAction('logging')
    try {
      await setRequestLogging(enabled)
    } catch (err) {
      toast.error(errorMessage(err))
      await loadStatus().catch(e => setInfoError(errorMessage(e)))
    } finally {
      setAction(null)
    }
  }
  const copy = async () => {
    const lines = [
      `MonkeyAI ${info?.version ?? '-'}`,
      `platform ${host.platform}`,
      `os ${info ? `${info.osName} / ${info.osVersion}` : '-'}`,
      `hostname ${info?.hostname || '-'}`,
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
  const errors = [...new Set([error, infoError, sync?.error, status?.requestLogging?.error].filter(Boolean))]
  const versions = [
    [t('settings.diagnostics.version'), info?.version],
    [t('settings.diagnostics.platform'), host.platform],
    [t('settings.diagnostics.osVersion'), info ? `${info.osName} / ${info.osVersion}` : undefined],
    [t('settings.diagnostics.hostname'), info?.hostname],
    ['Electron', info?.electron],
    ['Chrome', info?.chrome],
    ['Node', info?.node],
    [t('settings.diagnostics.protocol'), status?.engine?.protocolVersion],
  ]

  return (
    <div className="flex min-w-0 flex-col gap-5">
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
                  {new Date(sync.fetchedAt).toLocaleString(i18n.language)}
                </time>
              )}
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

      <details className="rounded-xl border [&[open]>summary>svg:last-child]:rotate-90">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm font-medium outline-none hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          {t('settings.diagnostics.details')}
          <HugeiconsIcon icon={ArrowRight01Icon} size={14} className="text-muted-foreground transition-transform motion-reduce:transition-none" />
        </summary>

        <div className="border-t px-4">
          <dl className="grid grid-cols-1 gap-x-8 gap-y-2 py-3 sm:grid-cols-2">
            {versions.filter(([, value]) => value).map(([label, value]) => (
              <div key={label} className="flex min-w-0 items-baseline gap-3 text-xs leading-5">
                <dt className="w-20 shrink-0 text-muted-foreground">{label}</dt>
                <dd className="min-w-0 break-all select-text">{value}</dd>
              </div>
            ))}
          </dl>

          <div className="space-y-1 border-t py-3">
            <PathRow label={t('settings.diagnostics.profileDir')} path={status?.profileDir ?? ''} />
            <PathRow label={t('settings.diagnostics.userDataDir')} path={info?.userDataDir ?? ''} />
            <PathRow label={t('settings.diagnostics.logsDir')} path={info?.logsDirectory ?? ''} />
            <PathRow label={t('settings.diagnostics.engineDir')} path={status?.engineDir ?? ''} />
            <PathRow label={t('settings.diagnostics.engineBin')} path={status?.engineBin ?? ''} />
          </div>

          <div className="flex items-center gap-3 border-t py-3.5">
            <Switch nativeButton render={<button type="button" />} id="request-logging"
              className="cursor-pointer data-unchecked:bg-foreground/30 data-disabled:cursor-not-allowed" aria-labelledby="request-logging-label" aria-describedby="request-logging-hint"
              checked={status?.requestLogging?.enabled ?? false} disabled={!ready || !status?.requestLogging || action !== null}
              onCheckedChange={enabled => void toggleLogging(enabled)} />
            <div className="min-w-0">
              <label htmlFor="request-logging" id="request-logging-label" className="text-sm font-medium">{t('settings.diagnostics.requestLogging')}</label>
              <p id="request-logging-hint" className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                {t(status && !status.requestLogging ? 'settings.diagnostics.loggingUnavailable' : 'settings.diagnostics.loggingHint')}
              </p>
            </div>
          </div>
        </div>
      </details>
    </div>
  )
}
