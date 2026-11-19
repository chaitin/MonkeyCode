/**
 * [INPUT]: 依赖账号详情、运行时能力与操作记录 API，复用设备页的幂等更新入口。
 * [OUTPUT]: 显示规格、采样用量、预付账务、版本及操作记录。按本机时区显示时间，读取失败保留实例快照。
 * [POS]: 云电脑详情和已停止实例的版本更新入口；当前连接状态与历史操作成功分开呈现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ENVIRONMENT_PAGE_SIZE, ENVIRONMENT_POLL_MS, ENVIRONMENT_MAX_BACKOFF_MS, environmentState, type CloudEnvironment, type EnvironmentOperation, type EnvironmentRuntime } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import type { EnvironmentClient } from '@/services/environments'

export function CloudComputerDetails({ initial, client, canChange, onUpgrade, actionError, onClose }: { initial: CloudEnvironment; client: EnvironmentClient; canChange: boolean; onUpgrade(id: string, generation: number, version: string): Promise<boolean>; actionError?: string; onClose(): void }) {
  const { t, i18n } = useTranslation()
  const [environment, setEnvironment] = useState(initial)
  const [operations, setOperations] = useState<EnvironmentOperation[] | null>(null)
  const [page, setPage] = useState(1)
  const [runtime, setRuntime] = useState<EnvironmentRuntime | null>(null)
  const [failure, setFailure] = useState('')
  useEffect(() => {
    let canceled = false, delay = ENVIRONMENT_POLL_MS
    let timer: ReturnType<typeof setTimeout>
    setOperations(null)
    const poll = async () => {
      let code = ''
      try {
        const [detail, history, info] = await Promise.all([client.get(initial.id), client.operations(initial.id, page), client.runtime(initial.id)])
        if (canceled) return
        if (detail.data) setEnvironment(detail.data)
        if (history.data) setOperations(history.data.items)
        setRuntime(info.data)
        const runtimeError = info.error?.code
        code = detail.error?.code || history.error?.code || (runtimeError === 'not_found' || runtimeError === 'unsupported' ? '' : runtimeError) || ''
      } catch { code = 'unavailable' }
      if (canceled) return
      setFailure(code)
      delay = code ? Math.min(delay * 2, ENVIRONMENT_MAX_BACKOFF_MS) : ENVIRONMENT_POLL_MS
      timer = setTimeout(() => { void poll() }, delay)
    }
    void poll()
    return () => { canceled = true; clearTimeout(timer) }
  }, [client, initial.id, page])
  const p = 'settings.cloudComputers.'
  const status = environmentState(environment)
  const billing = environment.billing
  const usage = environment.usage
  const error = failure || actionError
  const sample = [
    usage?.cpu_cores != null && t(p + 'usedCores', { cpu: Number(usage.cpu_cores.toFixed(2)) }),
    usage?.memory_bytes != null && t(p + 'usedMemory', { memory: Number((usage.memory_bytes / 1024 ** 3).toFixed(2)) }),
  ].filter(Boolean).join(' · ')
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}><DialogContent className="max-h-[85vh] overflow-auto sm:max-w-md">
    <DialogHeader><DialogTitle className="break-words pr-6">{environment.name}</DialogTitle><DialogDescription>{status === 'offline' ? t(p + 'offlineHint') : t(`${p}states.${status}`)}</DialogDescription></DialogHeader>
    {error && <p role="alert" className="text-sm text-destructive">{t(`${p}errors.${error}`, { defaultValue: t(`${p}errors.unavailable`) })}</p>}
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
    {(runtime || environment.runtime_version) && <div className="space-y-1 text-sm">
      <p>{t(p + 'runtimeVersion', { version: runtime?.current_version || environment.runtime_version || t(p + 'unknownVersion') })}</p>
      {runtime?.update_available && <p>{t(p + 'latest', { version: runtime.latest_version })}</p>}
      {runtime?.reason && (runtime.update_available || !runtime.latest_version) && <p className="text-muted-foreground">{runtime.reason}</p>}
      {runtime?.can_update && runtime.update_available && environment.desired === 'stopped' && environment.generation === environment.observed_generation && runtime.operation?.status !== 'pending' && <Button size="sm" variant="outline" disabled={!canChange || !!failure} onClick={() => {
        void onUpgrade(environment.id, environment.generation, runtime.latest_version).then(ok => { if (ok) onClose() })
      }}>{t(p + 'actions.upgrade')}</Button>}
    </div>}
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
  </DialogContent></Dialog>
}
