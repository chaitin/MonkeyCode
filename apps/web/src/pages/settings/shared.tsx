/**
 * [INPUT]: 依赖设置仓库、会话连接状态、宿主路径入口与统一错误提示。
 * [OUTPUT]: 设备离线时仍可刷新账号策略和作者清单。刷新目录时同步重读账号策略。 导出账号目录管理入口、配置加载 hook（按界面语言本地化）、加载提示、单类目录刷新入口、重启提示，以及从左到右显示原文的可复制路径行。
 * [POS]: 设置分区的共享交互；区分正在连接与连接失败，运行时就绪后读取配置；手动刷新失败交给共享通知。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useResourcePolicy } from './ResourcePolicy'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ManagedResourceType } from '@monkeyai/protocol'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { FolderOpenIcon, RefreshIcon } from '@hugeicons/core-free-icons'
import { Alert, AlertDescription } from '@monkeyai/ui/components/alert'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useSettings } from '@/features/settings/store'
import { localizeConfig } from '@/features/settings/localized'
import { useSessions } from '@/features/sessions/store'
import { host, windowTarget } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { errorMessage } from '@/shared/errors'

/** 进入设置页时拉一次配置；运行时没连上就等它连上。返回的配置已按界面语言本地化，只用于展示 */
export function useSettingsData() {
  const { i18n } = useTranslation()
  const ready = useSessions((s) => s.ready)
  const connectError = useSessions((s) => s.connectError)
  const config = useSettings((s) => s.config)
  const loading = useSettings((s) => s.loading)
  const error = useSettings((s) => s.error)
  const load = useSettings((s) => s.load)
  useEffect(() => {
    if (ready && !config && !loading && !error) void load()
  }, [ready, config, loading, error, load])
  const catalogReadOnly = windowTarget?.()?.transport === 'relay' && config?.accountResourceWrites !== true
  return { catalogReadOnly, config: config && localizeConfig(config, i18n.language), loading: !ready ? !config && !connectError : loading, error: !ready && connectError ? connectError : error }
}

/** 设备保留本机默认开关，账号目录编辑交给当前登录用户的主窗口。 */
export function ManageInMain({ section }: { section: 'models' | 'rules' | 'skills' | 'experts' | 'tools' }) {
  const { t } = useTranslation()
  const settings = host.applicationSettings
  if (!settings) return null
  return <Button variant="outline" size="sm" onClick={() => void settings.open(section).catch(notifyError)}>
    {t('settings.resources.manageInMain', { section: t('settings.sections.' + section) })}
  </Button>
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
              .catch((err: Error) => toast.error(/sessions_running/.test(err.message) ? t('settings.restart.blocked') : errorMessage(err)))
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

export function RefreshResources({ kind }: { kind: ManagedResourceType | 'model' }) {
  const { t } = useTranslation()
  const { refresh: refreshPolicy } = useResourcePolicy()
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
      disabled={(!ready && !refreshPolicy) || busy}
      aria-label={t('settings.resources.refresh')}
      title={t('settings.resources.refresh')}
      onClick={() => {
        if (inFlight.current) return
        refreshPolicy?.()
        if (!ready) return
        inFlight.current = true
        setBusy(true)
        void refresh(kind)
          .catch((error) => {
            if (active.current) notifyError(error)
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
      <code dir="ltr" className="min-w-0 flex-1 truncate font-mono text-xs select-text" title={path}>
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
