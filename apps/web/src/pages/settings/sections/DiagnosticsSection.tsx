import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { AppInfo } from '@monkeyai/host-bridge'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { hostErrorMessage } from '@/features/auth/store'
import { useSettings } from '@/features/settings/store'
import { host } from '@/services/host'
import { PathRow, SectionLoading, useSettingsData } from '../shared'

export function DiagnosticsSection() {
  const { t } = useTranslation()
  const { loading } = useSettingsData()
  const status = useSettings((s) => s.status)
  const sync = useSettings((s) => s.config?.models.status ?? null)
  const loadStatus = useSettings((s) => s.loadStatus)
  const restart = useSettings((s) => s.restartEngine)
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void host.getAppInfo().then(setInfo)
  }, [])

  if (loading && !status) return <SectionLoading />

  const requests = status?.httpRequests ?? []
  const requestLines = requests.map((request) => `${request.at} ${request.method} ${request.url} → ${request.status ?? request.error ?? 'failed'} (${request.durationMs} ms)`)
  const lines = [
    `MonkeyAI ${info?.version ?? '-'} (electron ${info?.electron ?? '-'}, chrome ${info?.chrome ?? '-'}, node ${info?.node ?? '-'})`,
    `platform ${host.platform}`,
    `runtime ${info?.runtime ?? '-'}`,
    `server ${status?.serverUrl ?? '-'}`,
    `engine ${status?.engine ? `${status.engine.name} ${status.engine.version} (protocol ${status.engine.protocolVersion})` : 'not running'}`,
    `engine bin ${status?.engineBin ?? '-'}`,
    `team config ${sync ? `${sync.state} ${sync.version ?? ''} fetched ${sync.fetchedAt ?? '-'} key ${sync.keyPrefix ?? '-'} (${sync.error ?? 'ok'})` : 'none'}`,
    `profile ${status?.profileDir ?? '-'}`,
    `userData ${info?.userDataDir ?? '-'}`,
    ...requestLines,
  ]

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('settings.diagnostics.app')}</h3>
        <dl className="grid grid-cols-[auto_1fr] gap-x-8 gap-y-2 text-sm">
          <dt className="text-muted-foreground">{t('settings.diagnostics.version')}</dt>
          <dd>
            {info?.version ?? '-'}
            <span className="ml-2 text-xs text-muted-foreground">
              Electron {info?.electron} · Chrome {info?.chrome} · Node {info?.node}
            </span>
          </dd>
          <dt className="text-muted-foreground">{t('settings.diagnostics.runtime')}</dt>
          <dd>
            <Badge variant={info?.runtime === 'ready' ? 'secondary' : 'outline'}>{t(`settings.diagnostics.status.${info?.runtime ?? 'stopped'}`)}</Badge>
          </dd>
          <dt className="text-muted-foreground">{t('settings.diagnostics.engine')}</dt>
          <dd>
            {status?.engine ? (
              <>
                {status.engine.name} {status.engine.version}
                <span className="ml-2 text-xs text-muted-foreground">{t('settings.diagnostics.protocol', { version: status.engine.protocolVersion })}</span>
              </>
            ) : (
              <span className="text-muted-foreground">{t('settings.diagnostics.notRunning')}</span>
            )}
          </dd>
          <dt className="text-muted-foreground">{t('settings.diagnostics.server')}</dt>
          <dd className="break-all font-mono text-xs">{status?.serverUrl ?? '-'}</dd>
          <dt className="text-muted-foreground">{t('settings.diagnostics.sessions')}</dt>
          <dd>{status?.sessions.length ?? 0}</dd>
          <dt className="text-muted-foreground">{t('settings.diagnostics.teamConfig')}</dt>
          <dd>
            {sync ? (
              <>
                {t(`settings.models.syncState.${sync.state}`)}
                <span className="ml-2 text-xs text-muted-foreground">
                  {sync.version ? sync.version.slice(0, 19) : '-'} · {sync.fetchedAt ? new Date(sync.fetchedAt).toLocaleString() : '-'}
                  {sync.keyPrefix ? ` · ${sync.keyPrefix} → ${sync.keyExpiresAt?.slice(0, 10)}` : ''}
                </span>
                {sync.error && <span className="ml-2 text-xs text-destructive">{sync.error}</span>}
              </>
            ) : (
              <span className="text-muted-foreground">{t('settings.diagnostics.noTeam')}</span>
            )}
          </dd>
        </dl>
      </section>

      <section className="flex flex-col gap-2">
        <PathRow label={t('settings.diagnostics.engineBin')} path={status?.engineBin ?? ''} />
        <PathRow label={t('settings.diagnostics.engineDir')} path={status?.engineDir ?? ''} />
        <PathRow label={t('settings.diagnostics.profileDir')} path={status?.profileDir ?? ''} />
        <PathRow label={t('settings.diagnostics.userDataDir')} path={info?.userDataDir ?? ''} />
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('settings.diagnostics.requests')}</h3>
        <p className="text-xs text-muted-foreground">{t('settings.diagnostics.requestsHint')}</p>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md border p-3 text-xs">{requestLines.join('\n') || t('settings.diagnostics.noRequests')}</pre>
      </section>

      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            restart()
              .then(() => toast.success(t('settings.restart.done')))
              .catch((err: Error) => toast.error(/sessions_running/.test(err.message) ? t('settings.restart.blocked') : hostErrorMessage(err)))
              .finally(() => setBusy(false))
          }}
        >
          {t(busy ? 'settings.restart.busy' : 'settings.diagnostics.restart')}
        </Button>
        <Button size="sm" variant="outline" onClick={() => void loadStatus()}>
          {t('settings.diagnostics.refresh')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            void navigator.clipboard.writeText(lines.join('\n')).then(() => toast.success(t('settings.diagnostics.copied')))
          }}
        >
          {t('settings.diagnostics.copy')}
        </Button>
      </div>
    </div>
  )
}
