/**
 * [INPUT]: 依赖宿主版本与更新状态、统一更新入口和自动下载选项。
 * [OUTPUT]: 展示可复制的应用版本、更新操作与偏好，检查 / 查看行为与账号菜单保持一致。
 * [POS]: 设置的更新分区，版本日志由独立更新弹窗承载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppInfo } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { BrandLogo } from '@/shared/ui/BrandLogo'
import { host } from '@/services/host'
import { useUpdateStatus } from '@/features/updates/useUpdateStatus'
import { useUpdateDialog } from '@/features/updates/dialog-store'
import { AutoDownloadOption } from '@/features/updates/AutoDownloadOption'
import { UpdateAction } from '@/features/updates/UpdateAction'
import { SectionHint } from '../shared'

export function UpdatesSection() {
  const { t } = useTranslation()
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [error, setError] = useState('')
  const { status, check } = useUpdateStatus()
  const show = useUpdateDialog(state => state.show)
  useEffect(() => {
    let active = true
    void host.getAppInfo().then(value => { if (active) setInfo(value) }).catch(() => {})
    return () => { active = false }
  }, [])

  const unavailable = status.state === 'unsupported' || status.state === 'unconfigured'
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-center gap-4 rounded-xl border p-5">
        <BrandLogo alt="" className="size-12 rounded-xl" />
        <div className="min-w-0 flex-1 space-y-1">
          {/* 这里说的是桌面应用本身，不是团队品牌：按界面语言显示百智办公 / MonkeyAI */}
          <p className="font-medium">{t('app.name')}</p>
          <p className="text-xs text-muted-foreground select-text">{t('settings.updates.currentVersion', { version: info?.version ?? '—' })}</p>
        </div>
        <UpdateAction status={status} check={check} />
      </div>
      {unavailable ? <SectionHint>{t(`settings.updates.${status.state}`)}</SectionHint> : (
        <div className="space-y-3">
          <AutoDownloadOption enabled={status.autoDownload ?? false} onError={setError} />
          <SectionHint>{t(status.autoDownload ? 'settings.updates.autoDownloadHint' : 'settings.updates.askBeforeDownloadHint')}</SectionHint>
        </div>
      )}
      {status.version && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
          <span className="select-text">{t(status.skipped ? 'settings.updates.skipped' : status.state === 'none' ? 'settings.updates.latest' : 'settings.updates.available', { version: status.version })}</span>
          <Button variant="link" size="xs" className="h-auto p-0 text-xs" onClick={() => show(status.state === 'none' ? 'notes' : 'update')}>{t('settings.updates.viewNotes')}</Button>
          <Button variant="link" size="xs" className="h-auto p-0 text-xs" onClick={() => show('history')}>{t('settings.updates.viewHistory')}</Button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  )
}
