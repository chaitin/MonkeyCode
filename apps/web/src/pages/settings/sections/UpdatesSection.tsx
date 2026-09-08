import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppInfo, UpdateStatus } from '@monkeyai/host-bridge'
import { Alert, AlertDescription } from '@monkeyai/ui/components/alert'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { host } from '@/services/host'
import { SectionHint } from '../shared'

export function UpdatesSection() {
  const { t } = useTranslation()
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [status, setStatus] = useState<UpdateStatus>({ state: 'idle' })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void host.getAppInfo().then(setInfo)
    void host.getUpdateStatus().then(setStatus)
  }, [])

  const check = () => {
    setBusy(true)
    setStatus({ state: 'checking' })
    void host
      .checkForUpdates()
      .then(setStatus)
      .catch((err: Error) => setStatus({ state: 'error', message: err.message }))
      .finally(() => setBusy(false))
  }

  const statusText = (() => {
    switch (status.state) {
      case 'checking':
        return t('settings.updates.checking')
      case 'none':
        return t('settings.updates.latest')
      case 'available':
        return t('settings.updates.available', { version: status.version })
      case 'downloaded':
        return t('settings.updates.downloaded', { version: status.version })
      case 'error':
        return t('settings.updates.error', { message: status.message ?? '' })
      case 'unsupported':
        return t('settings.updates.unsupported')
      default:
        return ''
    }
  })()

  return (
    <div className="flex max-w-xl flex-col gap-6">
      <dl className="grid grid-cols-[auto_1fr] gap-x-8 gap-y-3 text-sm">
        <dt className="text-muted-foreground">{t('settings.updates.current')}</dt>
        <dd>{info ? `${info.version}` : '-'}</dd>
        {info?.packaged && (
          <>
            <dt className="text-muted-foreground">{t('settings.updates.channel')}</dt>
            <dd className="text-muted-foreground">{t('settings.updates.channelHint')}</dd>
          </>
        )}
      </dl>
      {status.state === 'unsupported' ? (
        <SectionHint>{statusText}</SectionHint>
      ) : (
        <>
          {statusText && (
            <Alert variant={status.state === 'error' ? 'destructive' : 'default'}>
              {status.state === 'checking' && <Spinner />}
              <AlertDescription>{statusText}</AlertDescription>
            </Alert>
          )}
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={check}>
              {t(busy ? 'settings.updates.checking' : 'settings.updates.check')}
            </Button>
            {status.state === 'downloaded' && (
              <Button size="sm" onClick={() => void host.installUpdate()}>
                {t('settings.updates.install')}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
