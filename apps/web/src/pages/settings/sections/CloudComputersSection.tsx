/**
 * [INPUT]: 依赖云电脑生命周期、实例新版提示与设备 ID；宿主打开入口重新查询设备目录。
 * [OUTPUT]: 展示云电脑列表、申请及启停删除确认。启动确认按窗口语言显示小时单价和已付费截止时间。
 * [POS]: 设备设置的云资源视图；目标和当前观察代次均确认删除后隐藏实例，失败与进行中的操作保持可见。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUpRight01Icon, MonitorCloudIcon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { environmentState, ENVIRONMENT_PAGE_SIZE, type CloudEnvironment } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { DropdownMenuItem } from '@monkeyai/ui/components/dropdown-menu'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { host } from '@/services/host'
import type { CloudComputersState } from '@/features/settings/useCloudComputers'
import { formatBillingDate, formatCredits } from '@/features/billing/format'
import { ResourceActions } from '../ResourceEditor'
import { CloudComputerCreate } from './CloudComputerCreate'
import { CloudComputerDetails } from './CloudComputerDetails'

const prefix = 'settings.cloudComputers.'
export function CloudComputersSection({ state, creating, onCreatingChange, hidden }: { state: CloudComputersState; creating: boolean; onCreatingChange(value: boolean): void; hidden?: boolean }) {
  const { t, i18n } = useTranslation()
  const [confirmation, setConfirmation] = useState<{ action: 'start' | 'stop' | 'delete'; environment: CloudEnvironment } | null>(null)
  const [details, setDetails] = useState<{ environment: CloudEnvironment; view: 'details' | 'runtime' } | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const [openFailed, setOpenFailed] = useState(false)
  const active = state.items.filter(environment => environmentState(environment) !== 'deleted')
  const message = (code: string) => t(`${prefix}errors.${code}`, { defaultValue: t(`${prefix}errors.unavailable`) })
  const confirmChange = async () => {
    if (!confirmation) return
    const { action, environment } = confirmation
    const ok = await state.change({ action, id: environment.id, generation: environment.generation })
    // --- 从版本面板发起时，失败也回到该实例，显示错误并重读可用操作。 ---
    if (ok || details) setConfirmation(null)
  }
  const open = async (machineId: string) => {
    setOpening(machineId); setOpenFailed(false)
    try { await host.devices.open(machineId, { newWindow: true }) }
    catch { setOpenFailed(true); state.refresh() }
    finally { setOpening(null) }
  }
  if (!state.supported && (!state.issue || state.issue.code === 'unsupported')) return null
  return <section hidden={hidden} aria-label={t(`${prefix}title`)} className="space-y-2">
    <div className="flex min-h-8 items-center justify-between gap-3">
      <h3 className="shrink-0 text-xs font-medium text-muted-foreground">{t(`${prefix}title`)}</h3>
      {state.catalogError && <p role="status" title={message(state.catalogError)} className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{message(state.catalogError)}</p>}
      {state.supported && <Button size="sm" variant="outline" disabled={!state.canCreate} onClick={() => onCreatingChange(true)}>
        <HugeiconsIcon icon={PlusSignIcon} size={14} aria-hidden="true" />{t(`${prefix}create`)}
      </Button>}
    </div>
    {state.issue && <p role="alert" className="text-sm text-destructive">{message(state.issue.code)}</p>}
    {openFailed && <p role="alert" className="text-sm text-destructive">{t(`${prefix}openFailed`)}</p>}
    {state.supported && !active.length && <p className="py-2 text-xs text-muted-foreground">{t(`${prefix}${state.page > 1 || state.items.length >= ENVIRONMENT_PAGE_SIZE ? 'pageEmpty' : 'empty'}`)}</p>}
    {active.length > 0 && <ul data-cloud-list="active" className="divide-y divide-border/50 overflow-hidden rounded-lg bg-muted/35">
      {active.map(environment => {
        const status = environmentState(environment)
        const statusLabel = t(`${prefix}states.${status}`)
        const removed = environment.desired === 'deleted'
        const update = state.runtimeUpdateFor(environment)
        const machineId = status === 'running' ? environment.machine_id : null
        const canStart = status === 'stopped'
        const hasAction = !!machineId || canStart
        const connecting = opening === machineId
        const changing = ['starting', 'stopping', 'deleting'].includes(status)
        const dot = status === 'failed' ? 'bg-destructive' : changing ? 'bg-primary-text' : 'bg-muted-foreground/35'
        return <li key={environment.id} data-cloud-row={environment.id} className="grid min-h-12 grid-cols-[20px_minmax(0,1fr)_7.5rem_32px] items-center gap-x-3 px-4 py-2 transition-colors hover:bg-muted/35 motion-reduce:transition-none max-sm:grid-cols-[20px_minmax(0,1fr)_auto_32px]">
          <HugeiconsIcon icon={MonitorCloudIcon} size={20} className="text-muted-foreground max-sm:row-span-2" aria-hidden="true" />
          <div className={`flex min-w-0 items-center gap-2 ${hasAction ? 'max-sm:row-span-2' : 'max-sm:col-span-2'}`}>
            <button type="button" className="min-w-0 truncate rounded-sm text-start text-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" title={environment.name} onClick={() => setDetails({ environment, view: 'details' })}><bdi>{environment.name}</bdi></button>
            {update && <button type="button" className="shrink-0 rounded-md bg-primary-text/8 px-1.5 py-0.5 text-xs font-medium text-primary-text hover:bg-primary-text/15 focus-visible:outline-2 focus-visible:outline-ring"
              aria-label={t(prefix + 'viewRuntimeUpdate', { name: environment.name, version: update })} title={t(prefix + 'runtimeUpdateHint', { version: update })}
              onClick={() => setDetails({ environment, view: 'runtime' })}>{t(prefix + 'hasUpdate')}</button>}
          </div>
          {machineId ? <Button size="sm" variant="secondary" className="col-start-3 row-start-1 min-w-14 justify-self-start max-sm:row-span-2" aria-label={t('settings.devices.openNamed', { name: environment.name })} disabled={!!state.issue || opening !== null || state.busy} onClick={() => { void open(machineId) }}>
            {connecting && <Spinner className="size-3" />}{t(connecting ? 'settings.devices.opening' : 'settings.devices.openAction')}
            {!connecting && <HugeiconsIcon icon={ArrowUpRight01Icon} size={14} className="size-3.5" aria-hidden="true" />}
          </Button> : canStart ? <Button size="sm" variant="secondary" className="col-start-3 row-start-1 min-w-14 justify-self-start max-sm:row-span-2" disabled={!state.canChange} onClick={() => setConfirmation({ action: 'start', environment })}>{t(`${prefix}actions.start`)}</Button>
            : <span data-cloud-status={status} title={statusLabel} className={`flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs max-sm:col-start-2 max-sm:col-span-2 max-sm:row-start-2 max-sm:mt-0.5 ${status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}>
            <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${dot}`} /><span className="truncate">{statusLabel}</span>
          </span>}
          <div className="col-start-4 row-start-1 max-sm:row-span-2">
            <ResourceActions name={environment.name}>
              <DropdownMenuItem onClick={() => setDetails({ environment, view: 'details' })}>{t(`${prefix}details`)}</DropdownMenuItem>
              {!removed && <DropdownMenuItem onClick={() => setDetails({ environment, view: 'runtime' })}>{t(`${prefix}actions.upgrade`)}</DropdownMenuItem>}
              {!removed && !canStart && <DropdownMenuItem disabled={!state.canChange} onClick={() => setConfirmation({ action: 'stop', environment })}>{t(`${prefix}actions.stop`)}</DropdownMenuItem>}
              {(!removed || status === 'failed') && <DropdownMenuItem disabled={!state.canChange} onClick={() => setConfirmation({ action: 'delete', environment })}>{t(`${prefix}actions.delete`)}</DropdownMenuItem>}
            </ResourceActions>
          </div>
        </li>
      })}
    </ul>}
    {(state.page > 1 || state.items.length >= ENVIRONMENT_PAGE_SIZE) && <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
      <Button size="sm" variant="ghost" disabled={state.page === 1 || state.busy} onClick={() => state.setPage(state.page - 1)}>{t(`${prefix}previous`)}</Button>
      <span aria-current="page">{t(`${prefix}page`, { page: state.page })}</span>
      <Button size="sm" variant="ghost" disabled={state.items.length < ENVIRONMENT_PAGE_SIZE || state.busy} onClick={() => state.setPage(state.page + 1)}>{t(`${prefix}next`)}</Button>
    </div>}
    {creating && state.client && <CloudComputerCreate state={state} client={state.client} onClose={() => { state.clearActionIssue(); onCreatingChange(false) }} />}
    <Dialog open={confirmation !== null} onOpenChange={value => { if (!value && !state.busy) { state.clearActionIssue(); setConfirmation(null) } }}>
      {confirmation && <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{t(`${prefix}confirm.${confirmation.action}`, { name: confirmation.environment.name })}</DialogTitle><DialogDescription>{t(`${prefix}${confirmation.action}Hint`)}</DialogDescription></DialogHeader>
        {confirmation.action === 'start' && confirmation.environment.billing && confirmation.environment.billing.state !== 'disabled' && <>
          <p className="text-sm">{t(prefix + 'hourly', { credits: formatCredits(confirmation.environment.billing.hourly_credits, i18n.language) })}</p>
          {confirmation.environment.billing.prepaid_until && <dl className="flex flex-wrap gap-x-2 text-sm">
            <dt>{t(prefix + 'prepaidThrough')}</dt>
            <dd><time dateTime={confirmation.environment.billing.prepaid_until}>{formatBillingDate(confirmation.environment.billing.prepaid_until, i18n.language, true)}</time></dd>
          </dl>}
        </>}
        {state.actionIssue && <p role="alert" className="text-sm text-destructive">{message(state.actionIssue.code)}</p>}
        <DialogFooter><Button variant="outline" disabled={state.busy} onClick={() => { state.clearActionIssue(); setConfirmation(null) }}>{t(`${prefix}close`)}</Button><Button variant={confirmation.action === 'delete' ? 'destructive' : 'default'} disabled={!state.canChange} onClick={() => { void confirmChange() }}>{t(`${prefix}actions.${confirmation.action}`)}</Button></DialogFooter>
      </DialogContent>}
    </Dialog>
    {details && !confirmation && state.client && <CloudComputerDetails
      key={details.environment.id + details.view}
      initial={state.items.find(item => item.id === details.environment.id) ?? details.environment}
      view={details.view}
      onRuntimeRead={state.recordRuntime}
      onShowRuntime={() => setDetails({ ...details, view: 'runtime' })}
      client={state.client}
      canChange={state.canChange}
      onRequestStop={environment => { state.clearActionIssue(); setConfirmation({ action: 'stop', environment }) }}
      onUpgrade={(id, generation, version) => state.change({ action: 'upgrade', id, generation, version })}
      actionError={state.actionIssue?.code ?? state.issue?.code}
      onClose={() => {
        if (state.busy) return
        state.clearActionIssue()
        setDetails(null)
      }}
    />}
  </section>
}
