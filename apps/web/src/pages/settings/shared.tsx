import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { FolderOpenIcon, RefreshIcon } from '@hugeicons/core-free-icons'
import { Alert, AlertDescription } from '@monkeyai/ui/components/alert'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { hostErrorMessage } from '@/features/auth/store'
import { useSettings } from '@/features/settings/store'
import { useSessions } from '@/features/sessions/store'
import { host } from '@/services/host'

/** 进入设置页时拉一次配置；运行时没连上就等它连上 */
export function useSettingsData() {
  const ready = useSessions((s) => s.ready)
  const config = useSettings((s) => s.config)
  const loading = useSettings((s) => s.loading)
  const error = useSettings((s) => s.error)
  const load = useSettings((s) => s.load)
  useEffect(() => {
    if (ready && !config && !loading && !error) void load()
  }, [ready, config, loading, error, load])
  return { config, loading: loading || (!ready && !config), error }
}

/** 配置改完提示重启引擎 */
export function RestartBanner() {
  const { t } = useTranslation()
  const needsRestart = useSettings((s) => s.needsRestart)
  const restart = useSettings((s) => s.restartEngine)
  const [busy, setBusy] = useState(false)
  if (!needsRestart) return null
  return (
    <Alert className="mb-6">
      <HugeiconsIcon icon={RefreshIcon} size={16} />
      <AlertDescription className="flex flex-wrap items-center gap-3">
        <span>{t('settings.restart.needed')}</span>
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
          {busy ? t('settings.restart.busy') : t('settings.restart.button')}
        </Button>
      </AlertDescription>
    </Alert>
  )
}

export function SectionHint({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>
}

export function SectionLoading() {
  const { t } = useTranslation()
  return (
    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Spinner />
      <span>{t('settings.common.loading')}</span>
    </div>
  )
}

export function RefreshResources() {
  const { t } = useTranslation()
  const refresh = useSettings((s) => s.syncNow)
  const ready = useSessions((s) => s.ready)
  const [busy, setBusy] = useState(false)
  const active = useRef(true),
    inFlight = useRef(false)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      disabled={!ready || busy}
      aria-label={t('settings.resources.refresh')}
      title={t('settings.resources.refresh')}
      onClick={() => {
        if (inFlight.current) return
        inFlight.current = true
        setBusy(true)
        void refresh()
          .catch((error) => {
            if (active.current) toast.error(hostErrorMessage(error))
          })
          .finally(() => {
            inFlight.current = false
            if (active.current) setBusy(false)
          })
      }}
    >
      {busy ? <Spinner /> : <HugeiconsIcon icon={RefreshIcon} size={16} />}
    </Button>
  )
}

/** 一行路径 + 定位按钮 */
export function PathRow({ label, path }: { label: string; path: string }) {
  const { t } = useTranslation()
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="w-32 shrink-0 text-muted-foreground">{label}</span>
      <code className="min-w-0 flex-1 truncate font-mono text-xs" title={path}>
        {path || '-'}
      </code>
      {path && (
        <Button variant="ghost" size="icon-sm" aria-label={t('settings.common.open')} title={t('settings.common.open')} onClick={() => void host.revealInFolder(path)}>
          <HugeiconsIcon icon={FolderOpenIcon} size={16} />
        </Button>
      )}
    </div>
  )
}

/** 统一的保存反馈 */
export async function runSave(fn: () => Promise<void>, savedText: string): Promise<boolean> {
  try {
    await fn()
    if (savedText) toast.success(savedText)
    return true
  } catch (err) {
    toast.error(hostErrorMessage(err))
    return false
  }
}
