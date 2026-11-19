/**
 * [INPUT]: 依赖账号详情、运行时能力与操作记录 API，以及列表提供的停机确认和幂等更新入口。
 * [OUTPUT]: 详情展示规格、账务与操作记录。版本面板按实例状态提供停机或更新按钮，并轮询进度。缺少版本接口时结束更新窗口的轮询。
 * [POS]: 云电脑菜单的详情与更新共用版本展示、停机条件和提交入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ENVIRONMENT_PAGE_SIZE, ENVIRONMENT_POLL_MS, ENVIRONMENT_MAX_BACKOFF_MS, environmentState, type CloudEnvironment, type EnvironmentOperation, type EnvironmentResult, type EnvironmentRuntime } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import type { EnvironmentClient } from '@/services/environments'

interface CloudComputerDetailsProps {
  initial: CloudEnvironment
  view: 'details' | 'runtime'
  client: EnvironmentClient
  canChange: boolean
  onRequestStop(environment: CloudEnvironment): void
  onUpgrade(id: string, generation: number, version: string): Promise<boolean>
  actionError?: string
  onClose(): void
}

export function CloudComputerDetails({ initial, view, client, canChange, onRequestStop, onUpgrade, actionError, onClose }: CloudComputerDetailsProps) {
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
      let code = ''
      let missingRuntime = false
      try {
        const [detail, info, history] = await Promise.all([
          client.get(initial.id), client.runtime(initial.id),
          view === 'details' ? client.operations(initial.id, page) : null,
        ])
        if (canceled) return
        if (detail.data) setEnvironment(detail.data)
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
  }, [client, initial.id, page, revision, view])
  const p = 'settings.cloudComputers.'
  const status = environmentState(environment)
  const billing = environment.billing
  const usage = environment.usage
  const error = failure || actionError
  const runtime = runtimeResult?.data
  const operation = runtime?.operation
  const pending = operation?.status === 'pending'
  const stopped = environment.desired === 'stopped' && (status === 'stopped' || status === 'failed')
  const hasUpdate = runtime?.update_available && !!runtime.latest_version && !pending
  const canUpgrade = hasUpdate && runtime.can_update && stopped
  const noNewerRelease = runtime?.current_version && runtime.latest_version && !runtime.update_available
  // --- 旧版接口用原文表达停机条件，保留其他阻塞原因。 ---
  const reason = runtime?.reason
  const stopReason = reason === 'environment_must_stop' || reason === '请先停止环境并等待宿主确认' || reason === '请先确认容器已停止'
  const needsStop = hasUpdate && !runtime.can_update && (!reason || stopReason)
    && (environment.desired === 'running' || (status === 'failed' && environment.desired === 'stopped' && stopReason))
  const upgrade = async (version: string) => {
    await onUpgrade(environment.id, environment.generation, version)
    setRuntimeResult(null)
    setRevision(value => value + 1)
  }
  const runtimePanel = <div className="space-y-2 text-sm">
    <p>{t(p + 'runtimeVersion', { version: runtime?.current_version || environment.runtime_version || t(p + 'unknownVersion') })}</p>
    {runtime?.latest_version && (runtime.update_available || (view === 'runtime' && !runtime.current_version)) && <p>{t(p + 'latest', { version: runtime.latest_version })}</p>}
    {view === 'runtime' && <div role="status" className="text-muted-foreground">
      {!runtimeResult && !failure && t('settings.devices.loading')}
      {runtimeResult?.error && !failure && t(p + 'errors.runtime_update_unsupported')}
      {operation && <p>{t(p + 'upgradeTarget', { version: operation.target_version })} · {t(p + 'operationStates.' + operation.status)}</p>}
      {!pending && noNewerRelease && t(p + (runtime.current_version === runtime.latest_version ? 'runtimeCurrent' : 'noNewerRuntime'))}
    </div>}
    {needsStop && <p className="text-muted-foreground">{t(p + 'upgradeStopHint')}</p>}
    {!pending && (runtime?.update_available || !runtime?.latest_version) && reason && !stopReason && <p className="text-muted-foreground">{reason}</p>}
    {(needsStop || canUpgrade) && <div className="flex justify-end pt-2">
      {needsStop && <Button size="sm" disabled={!canChange || !!failure} onClick={() => onRequestStop(environment)}>{t(p + 'stopComputer')}</Button>}
      {canUpgrade && <Button size="sm" disabled={!canChange || !!failure} onClick={() => { void upgrade(runtime.latest_version) }}>{t(p + 'upgradeTarget', { version: runtime.latest_version })}</Button>}
    </div>}
  </div>
  const sample = [
    usage?.cpu_cores != null && t(p + 'usedCores', { cpu: Number(usage.cpu_cores.toFixed(2)) }),
    usage?.memory_bytes != null && t(p + 'usedMemory', { memory: Number((usage.memory_bytes / 1024 ** 3).toFixed(2)) }),
  ].filter(Boolean).join(' · ')
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}><DialogContent closeLabel={t(p + 'close')} className="max-h-[85vh] overflow-auto sm:max-w-md">
    <DialogHeader>
      <DialogTitle className="break-words pr-6">{view === 'runtime' ? t(p + 'actions.upgrade') : environment.name}</DialogTitle>
      <DialogDescription>
        {view === 'runtime' && environment.name}
        {view === 'runtime' && !pending && ' · '}
        {(view === 'details' || !pending) && t(`${p}states.${status}`)}
      </DialogDescription>
    </DialogHeader>
    {error && <p role="alert" className="text-sm text-destructive">{t(`${p}errors.${error}`, { defaultValue: t(`${p}errors.unavailable`) })}</p>}
    {(view === 'runtime' || runtime || environment.runtime_version) && runtimePanel}
    {view === 'details' && <>
      <dl className="flex flex-wrap justify-between gap-x-4 gap-y-2 rounded-lg bg-muted/35 p-3 text-sm">
        <dt className="text-muted-foreground">{t(`${p}spec`)}</dt><dd>{t(`${p}resources`, { cpu: environment.spec.resource.cpu_millis / 1000, memory: Number((environment.spec.resource.memory_bytes / (1024 ** 3)).toFixed(2)) })}</dd>
      </dl>
      {sample && <p className="text-xs text-muted-foreground">{t(p + 'usage')} · {sample}{environment.usage_stale && <> · {t(p + 'staleSample')}</>}</p>}
      {billing && <section className="space-y-1 text-sm">
        <h3 className="font-medium">{t(p + 'billingStates.' + billing.state)}</h3>
        {billing.state !== 'disabled' && <p>{t(p + 'hourly', { credits: billing.hourly_credits })}</p>}
        <p>{t(p + 'settled', { credits: billing.settled_credits })}</p>
        {billing.prepaid_until && <p>{t(p + 'prepaid', { time: new Date(billing.prepaid_until).toLocaleString(i18n.language) })}</p>}
        {billing.budget?.low_balance && <p>{t(p + 'lowBalance', { balance: billing.budget.balance })}</p>}
        {billing.stop_reason && <p>{t(p + 'billingStop', { reason: t(p + 'billingReasons.' + billing.stop_reason, { defaultValue: billing.stop_reason }) })}</p>}
      </section>}
      {environment.reason && <p className="text-sm text-destructive">{t(`${p}reasons.${environment.reason}`, { defaultValue: t(`${p}states.failed`) })}</p>}
      <section aria-label={t(`${p}history`)} className="space-y-2">
        <h3 className="text-xs font-medium text-muted-foreground">{t(`${p}history`)}</h3>
        {operations === null && !failure && <p role="status" className="py-2 text-xs text-muted-foreground">{t('settings.devices.loading')}</p>}
        {operations?.length === 0 && <p className="py-2 text-xs text-muted-foreground">{t(`${p}historyEmpty`)}</p>}
        {operations !== null && operations.length > 0 && <ul className="divide-y divide-border/50 text-sm">{operations.map(operation => {
            const date = new Date(operation.created_at)
            const validDate = !Number.isNaN(date.getTime())
            return <li key={operation.id} className="space-y-1 py-3">
              <div className="flex justify-between gap-3"><span>{operation.kind === 'runtime_upgrade' ? t(p + 'upgradeTarget', { version: operation.target_version }) : operation.kind === 'create' ? t(p + 'actions.create') : t(`${p}operationActions.${operation.desired}`)}</span><span className={`text-xs ${operation.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}>{t(`${p}operationStates.${operation.status}`)}</span></div>
              <time dateTime={validDate ? operation.created_at : undefined} className="block text-xs text-muted-foreground">{validDate ? date.toLocaleString(i18n.language, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }) : '—'}</time>
              {operation.reason && <p className="text-xs text-destructive">{t(`${p}reasons.${operation.reason}`, { defaultValue: t(`${p}states.failed`) })}</p>}
            </li>
          })}</ul>}
        {(page > 1 || (operations?.length ?? 0) >= ENVIRONMENT_PAGE_SIZE) && <div className="flex justify-end gap-2"><Button size="sm" variant="ghost" disabled={page === 1} onClick={() => setPage(page - 1)}>{t(`${p}previous`)}</Button><Button size="sm" variant="ghost" disabled={(operations?.length ?? 0) < ENVIRONMENT_PAGE_SIZE} onClick={() => setPage(page + 1)}>{t(`${p}next`)}</Button></div>}
      </section>
    </>}
  </DialogContent></Dialog>
}
