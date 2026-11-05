/**
 * [INPUT]: 依赖云电脑状态、设备打开入口、共享图标与弹窗及双语文案。
 * [OUTPUT]: 保留底色卡片，行内沿用其他设备的单行布局；规格在详情查看，已删除实例隐藏。
 * [POS]: 设备设置的云资源视图；已确认删除且释放计算资源的实例不再展示，失败与进行中的操作保持可见。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUpRight01Icon, PlusSignIcon, ServerStack01Icon } from '@hugeicons/core-free-icons'
import { environmentCanStart, environmentConnectable, environmentState, isEnvironmentName, ENVIRONMENT_PAGE_SIZE, type CloudEnvironment } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { DropdownMenuItem } from '@monkeyai/ui/components/dropdown-menu'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { host } from '@/services/host'
import type { CloudComputersState } from '@/features/settings/useCloudComputers'
import { ResourceActions } from '../ResourceEditor'
import { CloudComputerDetails } from './CloudComputerDetails'

const prefix = 'settings.cloudComputers.'
const isDeleted = (environment: CloudEnvironment) => environment.desired === 'deleted' && environmentState(environment) === 'deleted' && !environment.compute_reserved
export function CloudComputersSection({ state, creating, onCreatingChange }: { state: CloudComputersState; creating: boolean; onCreatingChange(value: boolean): void }) {
  const { t } = useTranslation()
  const [confirmation, setConfirmation] = useState<{ action: 'stop' | 'delete'; environment: CloudEnvironment } | null>(null)
  const [details, setDetails] = useState<CloudEnvironment | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const [openFailed, setOpenFailed] = useState(false)
  const id = useId()
  const [name, setName] = useState('')
  const active = state.items.filter(environment => !isDeleted(environment))
  const message = (code: string) => t(`${prefix}errors.${code}`, { defaultValue: t(`${prefix}errors.unavailable`) })
  const open = async (environment: CloudEnvironment) => {
    if (!environmentConnectable(environment) || !environment.machine_id) return
    setOpening(environment.id); setOpenFailed(false)
    try { await host.devices.open(environment.machine_id, { newWindow: true }) }
    catch { setOpenFailed(true); state.refresh() }
    finally { setOpening(null) }
  }
  if (!state.supported && (!state.issue || state.issue.code === 'unsupported') && !state.pending.length) return null
  return <section aria-label={t(`${prefix}title`)} className="space-y-2">
    <div className="flex min-h-8 items-center justify-between gap-3">
      <h3 className="text-xs font-medium text-muted-foreground">{t(`${prefix}title`)}</h3>
      {state.supported && <Button size="sm" variant="outline" disabled={!state.canChange} onClick={() => onCreatingChange(true)}>
        <HugeiconsIcon icon={PlusSignIcon} size={14} aria-hidden="true" />{t(`${prefix}create`)}
      </Button>}
    </div>
    {state.issue && <p role="alert" className="text-sm text-destructive">{message(state.issue.code)}</p>}
    {state.actionIssue && <p role="alert" className="text-sm text-destructive">{message(state.actionIssue.code)}</p>}
    {openFailed && <p role="alert" className="text-sm text-destructive">{t(`${prefix}openFailed`)}</p>}
    {state.pending.length > 0 && <div role="status" className="space-y-2 rounded-lg border p-3 text-sm">
      <p>{t(`${prefix}pending`)}</p>
      {state.pending.map(record => { const mutation = record.mutation; return <div key={record.key} className="flex items-center justify-between gap-3">
        <span className="min-w-0 truncate">{t(`${prefix}actions.${mutation.action}`)} · {mutation.action === 'create' ? mutation.name : state.items.find(item => item.id === mutation.id)?.name || mutation.id}</span>
        <Button size="sm" variant="outline" disabled={state.busy} onClick={() => { void state.change(record) }}>{t(`${prefix}recover`)}</Button>
      </div> })}
    </div>}
    {state.supported && !active.length && <p className="py-2 text-xs text-muted-foreground">{t(`${prefix}${state.page > 1 || state.items.length >= ENVIRONMENT_PAGE_SIZE ? 'pageEmpty' : 'empty'}`)}</p>}
    {active.length > 0 && <ul data-cloud-list="active" className="divide-y divide-border/50 overflow-hidden rounded-lg bg-muted/35">
      {active.map(environment => {
        const status = environmentState(environment)
        const removed = environment.desired === 'deleted'
        const connectable = environmentConnectable(environment)
        const canStart = environmentCanStart(environment)
        const hasAction = connectable || canStart
        const connecting = opening === environment.id
        const changing = ['pending', 'preparing', 'starting', 'stopping', 'deleting', 'connecting'].includes(status)
        const dot = status === 'failed' ? 'bg-destructive' : changing ? 'bg-primary-text' : 'bg-muted-foreground/35'
        return <li key={environment.id} data-cloud-row={environment.id} className="grid min-h-12 grid-cols-[20px_minmax(0,1fr)_7.5rem_32px] items-center gap-x-3 px-4 py-2 transition-colors hover:bg-muted/35 motion-reduce:transition-none max-sm:grid-cols-[20px_minmax(0,1fr)_auto_32px]">
          <HugeiconsIcon icon={ServerStack01Icon} size={20} className="text-muted-foreground max-sm:row-span-2" aria-hidden="true" />
          <button type="button" className={`min-w-0 truncate rounded-sm text-left text-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring ${hasAction ? 'max-sm:row-span-2' : 'max-sm:col-span-2'}`} title={environment.name} onClick={() => setDetails(environment)}>{environment.name}</button>
          {connectable ? <Button size="sm" variant="secondary" className="col-start-3 row-start-1 min-w-14 justify-self-start max-sm:row-span-2" aria-label={t('settings.devices.openNamed', { name: environment.name })} disabled={!!state.issue || opening !== null || state.busy} onClick={() => { void open(environment) }}>
            {connecting && <Spinner className="size-3" />}{t(connecting ? 'settings.devices.opening' : 'settings.devices.openAction')}
            {!connecting && <HugeiconsIcon icon={ArrowUpRight01Icon} size={14} className="size-3.5" aria-hidden="true" />}
          </Button> : canStart ? <Button size="sm" variant="secondary" className="col-start-3 row-start-1 min-w-14 justify-self-start max-sm:row-span-2" disabled={!state.canChange} onClick={() => { void state.change({ action: 'start', id: environment.id, generation: environment.generation }) }}>{t(`${prefix}actions.start`)}</Button>
            : <span data-cloud-status={status} title={t(`${prefix}states.${status}`)} className={`flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs max-sm:col-start-2 max-sm:col-span-2 max-sm:row-start-2 max-sm:mt-0.5 ${status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}>
            <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${dot}`} /><span className="truncate">{t(`${prefix}states.${status}`)}</span>
          </span>}
          <div className="col-start-4 row-start-1 max-sm:row-span-2">
            <ResourceActions name={environment.name}>
              <DropdownMenuItem onClick={() => setDetails(environment)}>{t(`${prefix}details`)}</DropdownMenuItem>
              {!removed && !canStart && <DropdownMenuItem disabled={!state.canChange} onClick={() => setConfirmation({ action: 'stop', environment })}>{t(`${prefix}actions.stop`)}</DropdownMenuItem>}
              {(!removed || status === 'failed') && <DropdownMenuItem disabled={!state.canChange} onClick={() => setConfirmation({ action: 'delete', environment })}>{t(`${prefix}actions.delete`)}</DropdownMenuItem>}
            </ResourceActions>
          </div>
        </li>
      })}
    </ul>}
    {(state.page > 1 || state.items.length >= ENVIRONMENT_PAGE_SIZE) && <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
      <Button size="sm" variant="ghost" disabled={state.page === 1 || state.busy} onClick={() => state.setPage(state.page - 1)}>{t(`${prefix}previous`)}</Button>
      {t(`${prefix}page`, { page: state.page })}
      <Button size="sm" variant="ghost" disabled={state.items.length < ENVIRONMENT_PAGE_SIZE || state.busy} onClick={() => state.setPage(state.page + 1)}>{t(`${prefix}next`)}</Button>
    </div>}
    <Dialog open={creating} onOpenChange={value => { if (!state.busy) onCreatingChange(value) }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{t(`${prefix}create`)}</DialogTitle><DialogDescription>{t(`${prefix}createHint`)}</DialogDescription></DialogHeader>
        <label className="space-y-2 text-sm" htmlFor={id}>{t(`${prefix}name`)}<Input id={id} value={name} autoFocus disabled={state.busy || state.pending.length > 0} onChange={event => setName(event.target.value)} /></label>
        {name && !isEnvironmentName(name.trim()) && <p className="text-sm text-destructive">{t('settings.devices.invalidName')}</p>}
        {state.actionIssue && <p role="alert" className="text-sm text-destructive">{message(state.actionIssue.code)}</p>}
        {state.pending.length > 0 && <p role="status" className="text-sm text-muted-foreground">{t(`${prefix}pending`)}</p>}
        <DialogFooter><Button variant="outline" disabled={state.busy} onClick={() => onCreatingChange(false)}>{t(`${prefix}close`)}</Button><Button disabled={!state.canChange || !isEnvironmentName(name.trim())} onClick={() => { void state.change({ action: 'create', name: name.trim() }).then(ok => { if (ok) { setName(''); onCreatingChange(false) } }) }}>{state.busy && <Spinner className="size-4" />}{t(`${prefix}create`)}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={confirmation !== null} onOpenChange={value => { if (!value && !state.busy) setConfirmation(null) }}>
      {confirmation && <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{t(`${prefix}confirmTitle`, { action: t(`${prefix}actions.${confirmation.action}`), name: confirmation.environment.name })}</DialogTitle><DialogDescription>{t(`${prefix}${confirmation.action}Hint`)}</DialogDescription></DialogHeader>
        {state.actionIssue && <p role="alert" className="text-sm text-destructive">{message(state.actionIssue.code)}</p>}
        <DialogFooter><Button variant="outline" disabled={state.busy} onClick={() => setConfirmation(null)}>{t(`${prefix}close`)}</Button><Button variant={confirmation.action === 'delete' ? 'destructive' : 'default'} disabled={!state.canChange} onClick={() => { void state.change({ action: confirmation.action, id: confirmation.environment.id, generation: confirmation.environment.generation }).then(() => setConfirmation(null)) }}>{t(`${prefix}actions.${confirmation.action}`)}</Button></DialogFooter>
      </DialogContent>}
    </Dialog>
    {details && state.client && <CloudComputerDetails key={details.id} initial={details} client={state.client} onClose={() => setDetails(null)} />}
  </section>
}
