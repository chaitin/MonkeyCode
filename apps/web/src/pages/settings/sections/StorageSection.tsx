/**
 * [INPUT]: 依赖固定窗口目标、宿主数据位置接口、路径行与错误文案映射。
 * [OUTPUT]: 提供 StorageSection，数据路径和占用空间可复制；展示迁移与旧数据删除状态，发起位置更改（迁移现有数据，或在空目标里重新开始）。
 * [POS]: 本机存储设置；远程窗口不调用本机接口，迁移由主进程重启后执行，页面只确认已签发计划。
 * 数量与空间按窗口语言显示，日志和所选目录保留原始路径。失败原因来自位置记录，旧记录允许缺少原因。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DataLocationPlan, DataLocationStatus, DataLocationUsage } from '@monkeyai/host-bridge'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@monkeyai/ui/components/alert-dialog'
import { Alert, AlertDescription } from '@monkeyai/ui/components/alert'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { RadioGroup, RadioGroupItem } from '@monkeyai/ui/components/radio-group'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { ErrorCode } from '@monkeyai/protocol'
import { host, windowTarget } from '@/services/host'
import { friendlyError } from '@/shared/errors'
import { notifyError } from '@/shared/notify-error'
import { PathRow } from '../shared'
import { formatBytes } from '@/shared/bytes'

// 旧数据在后台删除时轮询状态，删完就停
const CLEANUP_POLL_MS = 2000
// 上次迁移的提示只在一周内显示，之后就不再打扰
const RESULT_VISIBLE_MS = 7 * 24 * 60 * 60 * 1000

export function StorageSection() {
  const { t, i18n } = useTranslation()
  const [status, setStatus] = useState<DataLocationStatus | null>(null)
  const [usage, setUsage] = useState<DataLocationUsage | null>(null)
  const [plan, setPlan] = useState<DataLocationPlan | null>(null)
  // 删除原位置的数据由用户主动勾选，默认保留
  const [deleteSource, setDeleteSource] = useState(false)
  // 目标是空的时可以不迁移、在那里重新开始；默认迁移，目标磁盘放不下现有数据时只能重新开始
  const [startFresh, setStartFresh] = useState(false)
  const [busy, setBusy] = useState(false)
  const supported = host.kind === 'electron' && windowTarget()?.transport !== 'relay'

  const refresh = useCallback(async () => {
    try {
      setStatus(await host.dataLocation.get())
    } catch (error) {
      notifyError(error)
    }
  }, [])

  useEffect(() => {
    if (!supported) return
    let active = true
    void refresh()
    void host.dataLocation.usage().then((value) => { if (active) setUsage(value) }).catch(() => {})
    return () => {
      active = false
    }
  }, [supported, refresh])

  const cleanupActive = status?.cleanup?.state === 'pending' || status?.cleanup?.state === 'running'
  useEffect(() => {
    if (!cleanupActive) return
    const timer = setInterval(() => void refresh(), CLEANUP_POLL_MS)
    return () => clearInterval(timer)
  }, [cleanupActive, refresh])

  // 迁回系统盘也走这里：选中默认位置所在的文件夹即可，没有单独的“恢复默认位置”
  const choose = async () => {
    setBusy(true)
    try {
      const next = await host.dataLocation.pick()
      if (!next) return
      setDeleteSource(false)
      setStartFresh(next.mode === 'copy' && !next.copyFits)
      setPlan(next)
    } catch (error) {
      notifyError(error)
    } finally {
      setBusy(false)
    }
  }

  const confirm = async () => {
    const chosen = plan
    setPlan(null)
    if (!chosen) return
    setBusy(true)
    try {
      // 成功后应用会退出并重启进入迁移窗口，这里不用再更新界面。重新开始时原位置是那份数据唯一的去处，不删
      const fresh = chosen.mode === 'copy' && startFresh
      await host.dataLocation.apply(chosen.token, { deleteSource: chosen.mode === 'copy' && !fresh && deleteSource, startFresh: fresh })
    } catch (error) {
      notifyError(error)
      setBusy(false)
    }
  }

  if (!supported) return <p className="text-sm text-muted-foreground">{t('settings.storage.unsupported')}</p>

  const locked = status?.source === 'env'
  const last = status?.lastResult
  const result = last && Date.now() - Date.parse(last.finishedAt) < RESULT_VISIBLE_MS ? last : null
  const cleanup = status?.cleanup
  const translate = (key: string, options?: Record<string, unknown>) => String(t(key, options))
  const title = plan?.mode === 'adopt' ? 'adoptTitle' : 'changeTitle'

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <section className="flex flex-col gap-3">
        <p className="text-sm leading-relaxed text-muted-foreground">{t('settings.storage.hint')}</p>
        <PathRow label={t('settings.storage.current')} path={status?.dir ?? ''} />
        <div className="flex items-center gap-2 text-sm">
          <span className="w-32 shrink-0 text-muted-foreground">{t('settings.storage.usage')}</span>
          {usage ? <span className="select-text">{formatBytes(usage.bytes, i18n.language)}</span> : <span className="flex items-center gap-2 text-muted-foreground"><Spinner className="size-3.5" />{t('settings.storage.measuring')}</span>}
          {status && <Badge variant="secondary" className="ms-auto">{t(`settings.storage.source.${status.source}`)}</Badge>}
        </div>
        {locked && (
          <Alert>
            <AlertDescription>{t('settings.storage.envLocked')}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={!status || locked || busy} onClick={() => void choose()}>{t('settings.storage.change')}</Button>
        </div>
      </section>

      {result && !result.ok && (
        <Alert variant={result.code === ErrorCode.dataLocationCancelled ? 'default' : 'destructive'}>
          <AlertDescription>
            {result.code === ErrorCode.dataLocationCancelled
              ? t('settings.storage.lastCancelled')
              : t('settings.storage.lastFailed', { reason: result.code ? friendlyError(result.code, translate) : t('errors.unknown') })}
          </AlertDescription>
        </Alert>
      )}
      {result?.ok && result.skippedLinks ? (
        <Alert>
          <AlertDescription>
            <span>{t('settings.storage.skippedLinks', { count: result.skippedLinks })}</span>
            <code dir="ltr" className="block w-fit select-text">logs/data-migration.log</code>
          </AlertDescription>
        </Alert>
      ) : null}
      {cleanup && (
        <Alert variant={cleanup.state === 'failed' ? 'destructive' : 'default'}>
          <AlertDescription>
            {cleanup.state === 'running'
              ? t('settings.storage.cleanupRunning', { dir: cleanup.dir })
              : cleanup.state === 'pending'
                ? t('settings.storage.cleanupPending', { dir: cleanup.dir })
                : cleanup.error === ErrorCode.credentialsLocked
                  // Windows 上解不开的原因是 Local State 里的密钥，不是系统钥匙串，提示不同
                  ? t(host.platform === 'win32' ? 'settings.storage.cleanupLockedWindows' : 'settings.storage.cleanupLocked', { dir: cleanup.dir })
                  : t('settings.storage.cleanupFailed', { dir: cleanup.dir })}
          </AlertDescription>
        </Alert>
      )}

      <AlertDialog open={plan !== null} onOpenChange={(value) => !value && setPlan(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(`settings.storage.${title}`)}</AlertDialogTitle>
            <AlertDialogDescription render={<div />} className="flex flex-col gap-2">
              <code dir="ltr" className="rounded bg-muted px-2 py-1 font-mono text-xs break-all text-foreground select-text">{plan?.target}</code>
              {plan?.mode === 'adopt' && <span>{t('settings.storage.adoptDesc')}</span>}
              <span>{t('settings.storage.restartDesc')}</span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {plan?.mode === 'copy' && (
            <RadioGroup value={startFresh ? 'fresh' : 'move'} onValueChange={(value) => setStartFresh(value === 'fresh')} className="gap-4 text-sm">
              <div className="flex flex-col gap-2">
                <label className={plan.copyFits ? 'flex cursor-pointer items-start gap-2 select-none' : 'flex items-start gap-2 select-none'}>
                  <RadioGroupItem value="move" disabled={!plan.copyFits} className="mt-0.5" />
                  <span className="flex flex-col gap-1">
                    {t('settings.storage.moveOption')}
                    <span className="text-xs text-muted-foreground">
                      {t('settings.storage.copySize', { size: formatBytes(plan.bytes, i18n.language) })}
                      {plan.freeBytes !== null && ` · ${t('settings.storage.freeSpace', { size: formatBytes(plan.freeBytes, i18n.language) })}`}
                    </span>
                    {!plan.copyFits && <span className="text-xs text-destructive">{t('settings.storage.noSpaceForMove')}</span>}
                  </span>
                </label>
                {!startFresh && (
                  <div className="flex flex-col gap-2 ps-6">
                    <span className="text-xs text-muted-foreground">{t('settings.storage.rebuildDesc')}</span>
                    <label className="flex cursor-pointer items-start gap-2 select-none">
                      <Checkbox className="mt-0.5" checked={deleteSource} onCheckedChange={(checked) => setDeleteSource(checked === true)} />
                      <span className="flex flex-col gap-1">
                        {t('settings.storage.deleteSource')}
                        {!deleteSource && <span className="text-xs text-muted-foreground">{t('settings.storage.keepSourceHint')}</span>}
                      </span>
                    </label>
                  </div>
                )}
              </div>
              <label className="flex cursor-pointer items-start gap-2 select-none">
                <RadioGroupItem value="fresh" className="mt-0.5" />
                <span className="flex flex-col gap-1">
                  {t('settings.storage.freshOption')}
                  <span className="text-xs text-muted-foreground">{t('settings.storage.freshDesc', { dir: status?.dir ?? '' })}</span>
                </span>
              </label>
            </RadioGroup>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirm()}>{t(plan?.mode === 'copy' && !startFresh ? 'settings.storage.confirmMove' : 'settings.storage.confirmSwitch')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
