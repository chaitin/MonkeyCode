/**
 * [INPUT]: 依赖账号详情、运行时与操作记录 API、停机和更新入口，以及共享的滚动反馈和积分格式。
 * [OUTPUT]: 固定设备标题与关闭入口，正文独立滚动。有新版时在版本号旁提供升级入口，账务保留积分精度，操作按本地日期分组。版本面板按实例状态提供停机或更新按钮，并轮询进度。缺少版本接口时结束更新窗口的轮询。
 * [POS]: 云电脑菜单的详情与更新共用版本展示、停机条件和提交入口。服务端返回的更新限制在此转为用户可读的提示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { CircleArrowUp02Icon, MonitorCloudIcon } from '@hugeicons/core-free-icons'
import { ENVIRONMENT_PAGE_SIZE, ENVIRONMENT_POLL_MS, ENVIRONMENT_MAX_BACKOFF_MS, environmentState, isCreditAmount, type CloudEnvironment, type EnvironmentOperation, type EnvironmentResult, type EnvironmentRuntime } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { hasRuntimeUpdate, type CloudComputersState } from '@/features/settings/useCloudComputers'
import { formatCredits } from '@/features/billing/format'
import { observeScrollActivity } from '@/shared/scroll-activity'
import type { EnvironmentClient } from '@/services/environments'

// --- 版本查询也会返回服务端原文，统一对应到界面使用的原因码。 ---
const updateReasonCodes = new Map([
  ['环境已删除', 'environment_deleted'],
  ['server 尚未配置 runtime 发行资源', 'runtime_update_unavailable'],
  ['server runtime 资源尚未准备完成', 'runtime_update_unavailable'],
  ['环境尚不支持保留容器更新 runtime', 'runtime_update_unsupported'],
  ['请先停止环境并等待宿主确认', 'environment_must_stop'],
  ['请先确认容器已停止', 'environment_must_stop'],
  ['宿主离线', 'host_unavailable'],
  ['请先升级宿主引擎', 'update_host_outdated'],
])

interface CloudComputerDetailsProps {
  initial: CloudEnvironment
  view: 'details' | 'runtime'
  client: EnvironmentClient
  canChange: boolean
  onRuntimeRead: CloudComputersState['recordRuntime']
  onShowRuntime(): void
  onRequestStop(environment: CloudEnvironment): void
  onUpgrade(id: string, generation: number, version: string): Promise<boolean>
  actionError?: string
  onClose(): void
}

function trackBodyScroll(body: HTMLDivElement | null) {
  if (body) return observeScrollActivity(body)
}

export function CloudComputerDetails({ initial, view, client, canChange, onRuntimeRead, onShowRuntime, onRequestStop, onUpgrade, actionError, onClose }: CloudComputerDetailsProps) {
  const { t, i18n } = useTranslation()
  const [environment, setEnvironment] = useState(initial)
  const [operations, setOperations] = useState<EnvironmentOperation[] | null>(null)
  const [page, setPage] = useState(1)
  const [runtimeResult, setRuntimeResult] = useState<EnvironmentResult<EnvironmentRuntime> | null>(null)
  const [revision, setRevision] = useState(0)
  const [failure, setFailure] = useState('')
  useEffect(() => {
    let canceled = false, delay = ENVIRONMENT_POLL_MS
    let timer: ReturnType<typeof setTimeout>
    setOperations(null)
    const poll = async () => {
      const requestedAt = performance.now()
      let code = ''
      let missingRuntime = false
      try {
        const [detail, info, history] = await Promise.all([
          client.get(initial.id), client.runtime(initial.id),
          view === 'details' ? client.operations(initial.id, page) : null,
        ])
        if (canceled) return
        if (detail.data) {
          setEnvironment(detail.data)
          onRuntimeRead(detail.data, info, requestedAt)
        }
        if (history?.data) setOperations(history.data.items)
        setRuntimeResult(info)
        const runtimeError = info.error?.code
        missingRuntime = runtimeError === 'not_found' || runtimeError === 'unsupported'
        code = detail.error?.code || history?.error?.code || (missingRuntime ? '' : runtimeError) || ''
      } catch { code = 'unavailable' }
      if (canceled) return
      setFailure(code)
      if (view === 'runtime' && missingRuntime && !code) return
      delay = code ? Math.min(delay * 2, ENVIRONMENT_MAX_BACKOFF_MS) : ENVIRONMENT_POLL_MS
      timer = setTimeout(() => { void poll() }, delay)
    }
    void poll()
    return () => { canceled = true; clearTimeout(timer) }
  }, [client, initial.id, onRuntimeRead, page, revision, view])
  const p = 'settings.cloudComputers.'
  const status = environmentState(environment)
  const billing = environment.billing
  const displayCredits = (value: string) => isCreditAmount(value) ? formatCredits(value, i18n.language) : value
  const usage = environment.usage
  const error = failure || actionError
  const runtime = runtimeResult?.data
  const operation = runtime?.operation
  const pending = operation?.status === 'pending'
  const stopped = environment.desired === 'stopped' && (status === 'stopped' || status === 'failed')
  const hasUpdate = hasRuntimeUpdate(runtime) && environment.desired !== 'deleted'
  const canUpgrade = hasUpdate && runtime.can_update && stopped
  const noNewerRelease = runtime?.current_version && runtime.latest_version && !runtime.update_available
  const reason = runtime?.reason && (updateReasonCodes.get(runtime.reason) ?? runtime.reason)
  const stopReason = reason === 'environment_must_stop'
  const needsStop = hasUpdate && !runtime.can_update && (!reason || stopReason)
    && (environment.desired === 'running' || (status === 'failed' && environment.desired === 'stopped' && stopReason))
  const upgrade = async (version: string) => {
    await onUpgrade(environment.id, environment.generation, version)
    setRuntimeResult(null)
    setRevision(value => value + 1)
  }
  const version = runtime?.current_version || environment.runtime_version
  const runtimePanel = view === 'runtime' && <div className="space-y-2 text-sm">
    <p>{t(p + 'runtimeVersion', { version: version || t(p + 'unknownVersion') })}</p>
    {runtime?.latest_version && (runtime.update_available || !runtime.current_version) && <p>{t(p + 'latest', { version: runtime.latest_version })}</p>}
    <div role="status" className="text-muted-foreground">
      {!runtimeResult && !failure && t('settings.devices.loading')}
      {runtimeResult?.error && !failure && t(p + 'errors.runtime_update_unsupported')}
      {operation && <p>{t(p + 'upgradeTarget', { version: operation.target_version })} · {t(p + 'operationStates.' + operation.status)}</p>}
      {!pending && noNewerRelease && t(p + (runtime.current_version === runtime.latest_version ? 'runtimeCurrent' : 'noNewerRuntime'))}
    </div>
    {needsStop && <p className="text-muted-foreground">{t(p + 'upgradeStopHint')}</p>}
    {!pending && (runtime?.update_available || !runtime?.latest_version) && reason && !stopReason && <p className="text-muted-foreground">{t(p + 'errors.' + reason, { defaultValue: t(p + 'errors.update_blocked') })}</p>}
    {(needsStop || canUpgrade) && <div className="flex justify-end pt-2">
      {needsStop && <Button size="sm" disabled={!canChange || !!failure} onClick={() => onRequestStop(environment)}>{t(p + 'stopComputer')}</Button>}
      {canUpgrade && <Button size="sm" disabled={!canChange || !!failure} onClick={() => { void upgrade(runtime.latest_version) }}>{t(p + 'upgradeTarget', { version: runtime.latest_version })}</Button>}
    </div>}
  </div>
  const sample = [
    usage?.cpu_cores != null && t(p + 'usedCores', { cpu: Number(usage.cpu_cores.toFixed(2)) }),
    usage?.memory_bytes != null && t(p + 'usedMemory', { memory: Number((usage.memory_bytes / 1024 ** 3).toFixed(2)) }),
  ].filter(Boolean).join(' · ')
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}><DialogContent closeLabel={t(p + 'close')} className="flex max-h-[min(85vh,calc(100svh-var(--titlebar-height)-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[30rem] [&>[data-slot=dialog-close]]:top-6">
    <DialogHeader className="flex-row items-center gap-3 border-b border-border/60 py-5 pr-16 pl-6">
      <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
        <HugeiconsIcon icon={MonitorCloudIcon} size={22} strokeWidth={1.7} />
      </span>
      <div className="min-w-0 space-y-1">
        <DialogTitle className="line-clamp-2 text-xl leading-tight font-semibold" title={view === 'details' ? environment.name : undefined}>{view === 'runtime' ? t(p + 'actions.upgrade') : environment.name}</DialogTitle>
        <DialogDescription className="flex items-baseline gap-1.5 text-xs">
          {view === 'runtime' && <span className="line-clamp-2">{environment.name}</span>}
          {(view === 'details' || !pending) && <span className="inline-flex shrink-0 items-center gap-1.5">
            <span aria-hidden="true" className={`size-1.5 rounded-full ${status === 'failed' ? 'bg-destructive' : status === 'running' ? 'bg-primary-text' : 'bg-muted-foreground/60'}`} />{t(`${p}states.${status}`)}
          </span>}
        </DialogDescription>
      </div>
    </DialogHeader>
    <div ref={trackBodyScroll} role="region" aria-label={t(p + (view === 'details' ? 'details' : 'actions.upgrade'))} tabIndex={0}
      className="auto-hide-scrollbar relative mx-2 mb-2 min-h-0 overflow-y-auto overscroll-contain rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring">
      <div className="space-y-5 px-4 pt-5 pb-4">
        {error && <p role="alert" className="text-sm text-destructive">{t(`${p}errors.${error}`, { defaultValue: t(`${p}errors.unavailable`) })}</p>}
        {view === 'details' && <section className="rounded-xl bg-muted/45 px-4 py-3.5">
          <dl className="grid grid-cols-2 gap-4">
            <div>
              <dt className="text-xs text-muted-foreground">{t(p + 'spec')}</dt>
              <dd className="mt-1 font-medium">{t(p + 'resources', { cpu: environment.spec.resource.cpu_millis / 1000, memory: Number((environment.spec.resource.memory_bytes / (1024 ** 3)).toFixed(2)) })}</dd>
            </div>
            {(version || runtime) && <div className="border-s border-border/70 ps-4">
              <dt className="text-xs text-muted-foreground">{t(p + 'runtimeLabel')}</dt>
              <dd className="mt-1 flex items-center gap-1 font-medium tabular-nums">
                <span className="min-w-0">{version || t(p + 'unknownVersion')}</span>
                {hasUpdate && <Tooltip>
                  <TooltipTrigger render={<Button type="button" size="icon-xs" variant="ghost" className="-my-1 text-primary-text" onClick={onShowRuntime} aria-label={t(p + 'upgradeTarget', { version: runtime.latest_version })} />}>
                    <HugeiconsIcon icon={CircleArrowUp02Icon} aria-hidden="true" className="size-4" />
                  </TooltipTrigger>
                  <TooltipContent>{t(p + 'runtimeUpdateHint', { version: runtime.latest_version })}</TooltipContent>
                </Tooltip>}
              </dd>
            </div>}
          </dl>
          {sample && <p className="mt-2 text-xs text-muted-foreground">{t(p + 'usage')} · {sample}{environment.usage_stale && <> · {t(p + 'staleSample')}</>}</p>}
        </section>}
        {runtimePanel}
        {view === 'details' && <>
          {billing && <section className="space-y-3 text-sm">
            <h3 className="font-semibold">{t(p + 'billingStates.' + billing.state)}</h3>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-right tabular-nums">
              {billing.state !== 'disabled' && <>
                <dt className="text-left text-muted-foreground">{t(p + 'hourlyRate')}</dt>
                <dd>{t(p + 'creditAmount', { credits: displayCredits(billing.hourly_credits) })}</dd>
              </>}
              <dt className="text-left text-muted-foreground">{t(p + 'settledTotal')}</dt>
              <dd className="text-base font-semibold">{t(p + 'creditAmount', { credits: displayCredits(billing.settled_credits) })}</dd>
              {billing.prepaid_until && <>
                <dt className="text-left text-muted-foreground">{t(p + 'prepaidThrough')}</dt>
                <dd><time dateTime={billing.prepaid_until}>{new Date(billing.prepaid_until).toLocaleString(i18n.language)}</time></dd>
              </>}
            </dl>
            {billing.budget?.low_balance && <p>{t(p + 'lowBalance', { balance: displayCredits(billing.budget.balance) })}</p>}
            {billing.stop_reason && <p>{t(p + 'billingStop', { reason: t(p + 'billingReasons.' + billing.stop_reason, { defaultValue: billing.stop_reason }) })}</p>}
          </section>}
          {environment.reason && <p className="text-sm text-destructive">{t(`${p}reasons.${environment.reason}`, { defaultValue: t(`${p}states.failed`) })}</p>}
          <section aria-label={t(`${p}history`)} className="space-y-3 border-t border-border/60 pt-4">
            <h3 className="text-sm font-semibold">{t(`${p}history`)}</h3>
            {operations === null && !failure && <p role="status" className="py-2 text-xs text-muted-foreground">{t('settings.devices.loading')}</p>}
            {operations?.length === 0 && <p className="py-2 text-xs text-muted-foreground">{t(`${p}historyEmpty`)}</p>}
            {operations && operations.length > 0 && <OperationTimeline operations={operations} />}
            {(page > 1 || (operations?.length ?? 0) >= ENVIRONMENT_PAGE_SIZE) && <div className="flex justify-end gap-2"><Button size="sm" variant="ghost" disabled={page === 1} onClick={() => setPage(page - 1)}>{t(`${p}previous`)}</Button><Button size="sm" variant="ghost" disabled={(operations?.length ?? 0) < ENVIRONMENT_PAGE_SIZE} onClick={() => setPage(page + 1)}>{t(`${p}next`)}</Button></div>}
          </section>
        </>}
      </div>
    </div>
  </DialogContent></Dialog>
}

function OperationTimeline({ operations }: { operations: EnvironmentOperation[] }) {
  const { t, i18n } = useTranslation()
  const p = 'settings.cloudComputers.'
  const dayFormat = new Intl.DateTimeFormat(i18n.language, { year: 'numeric', month: 'short', day: 'numeric' })
  const timeFormat = new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
  const rows = operations.map(operation => {
    const date = new Date(operation.created_at)
    const valid = !Number.isNaN(date.getTime())
    return { operation, day: valid ? dayFormat.format(date) : '', time: valid ? timeFormat.format(date) : '—' }
  })
  return <ol className="text-sm">{rows.map(({ operation, day, time }, index) => {
    const action = operation.kind === 'runtime_upgrade' ? t(p + 'upgradeTarget', { version: operation.target_version })
      : operation.kind === 'create' ? t(p + 'actions.create') : t(p + 'operationActions.' + operation.desired)
    return <li key={operation.id}>
      {day && day !== rows[index - 1]?.day && <h4 className="pt-2 pb-1 text-xs font-medium text-muted-foreground">{day}</h4>}
      <div className="relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-3 py-2.5 ps-4">
        {day === rows[index + 1]?.day && <span aria-hidden="true" className="absolute start-[3px] top-5 bottom-[-1.25rem] w-px bg-border" />}
        <span aria-hidden="true" className={`absolute start-0 top-[1.1rem] size-[7px] rounded-full ring-2 ring-popover ${operation.status === 'failed' ? 'bg-destructive' : 'bg-muted-foreground/50'}`} />
        <time className="text-xs text-muted-foreground tabular-nums" dateTime={day ? operation.created_at : undefined} aria-label={day ? day + ' ' + time : undefined}>{time}</time>
        <span className="font-medium">{action}</span>
        <span className={`max-w-28 text-end text-xs ${operation.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}>{t(p + 'operationStates.' + operation.status)}</span>
        {operation.reason && <p className="col-span-full mt-1 text-xs text-destructive">{t(p + 'reasons.' + operation.reason, { defaultValue: t(p + 'states.failed') })}</p>}
      </div>
    </li>
  })}</ol>
}
