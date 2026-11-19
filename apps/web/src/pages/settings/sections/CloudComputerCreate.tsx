/**
 * [INPUT]: 依赖账号规格目录、授权宿主、单价、共享 Select 与幂等变更入口。
 * [OUTPUT]: 呈现版本化规格、授权宿主与整小时估价，区分宿主机读取失败与提交失败。
 * [POS]: 设备页两个申请入口共用此表单，版本变更要求重新选择。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { environmentHourlyEstimate, isEnvironmentName, type EnvironmentHost } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Input } from '@monkeyai/ui/components/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import type { CloudComputersState } from '@/features/settings/useCloudComputers'
import type { EnvironmentClient } from '@/services/environments'

export function CloudComputerCreate({ state, client, onClose }: { state: CloudComputersState; client: EnvironmentClient; onClose(): void }) {
  const { t } = useTranslation()
  const p = 'settings.cloudComputers.'
  const nameErrorId = useId()
  const specFieldId = useId()
  const hostFieldId = useId()
  const [name, setName] = useState('')
  const [choice, setChoice] = useState('')
  const [hostId, setHostId] = useState('')
  const [hosts, setHosts] = useState<EnvironmentHost[]>([])
  const [hostError, setHostError] = useState('')
  useEffect(() => {
    if (state.actionIssue && ['specification_changed', 'specification_unavailable'].includes(state.actionIssue.code)) setChoice('')
  }, [state.actionIssue])
  useEffect(() => {
    const controller = new AbortController()
    void client.hosts(controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (result.error) setHostError(['invalid_environment_response', 'unavailable'].includes(result.error.code) ? 'hosts_load_failed' : result.error.code)
      else {
        setHosts(result.data)
        if (!result.data.some(host => host.available)) setHostError('no_hosts')
      }
    }).catch(() => { if (!controller.signal.aborted) setHostError('hosts_load_failed') })
    return () => controller.abort()
  }, [client])
  const spec = state.specifications.find(item => choice === item.id + '/' + item.version)
  const host = hostId ? hosts.find(item => item.id === hostId && item.available) : hosts.find(item => item.available)
  const specOptions = state.specifications.map(item => ({
    value: item.id + '/' + item.version,
    label: t(p + 'resources', { cpu: item.cpu_millis / 1000, memory: item.memory_bytes / 1024 ** 3 }),
  }))
  const hostOptions = [
    { value: '', label: t(p + 'autoHost'), disabled: false },
    ...hosts.map(item => ({ value: item.id, label: (item.name || item.id) + ' · ' + item.architecture, disabled: !item.available })),
  ]
  const estimate = spec && host ? environmentHourlyEstimate(spec, host.billing) : null
  const issue = state.actionIssue?.code || hostError || state.catalogError
  const submit = async () => {
    if (!state.canCreate || !spec || !host || !isEnvironmentName(name.trim())) return
    const ok = await state.change({ action: 'create', name: name.trim(), specification_id: spec.id, specification_version: spec.version, ...(hostId ? { host_id: hostId } : {}) })
    if (ok) onClose()
  }
  const invalidName = !!name && !isEnvironmentName(name.trim())
  return <Dialog open onOpenChange={value => { if (!value && !state.busy) onClose() }}>
    <DialogContent className="max-h-[85vh] overflow-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{t(p + 'create')}</DialogTitle>
        <DialogDescription>{t(p + 'createHint')}</DialogDescription>
      </DialogHeader>
      <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void submit() }}>
        <label className="grid gap-2 text-sm">{t(p + 'name')}
          <Input aria-invalid={invalidName} aria-describedby={invalidName ? nameErrorId : undefined} value={name} autoFocus disabled={state.busy} onChange={event => setName(event.target.value)} />
        </label>
        {invalidName && <p id={nameErrorId} className="text-sm text-destructive">{t('settings.devices.invalidName')}</p>}
        <div className="grid min-w-0 gap-2 text-sm">
          <label htmlFor={specFieldId}>{t(p + 'spec')}</label>
          <Select items={specOptions} value={spec ? choice : null} disabled={state.busy} onValueChange={value => setChoice(value ?? '')}>
            <SelectTrigger id={specFieldId} className="w-full"><SelectValue placeholder={t(p + 'chooseSpec')} /></SelectTrigger>
            <SelectContent>{specOptions.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="grid min-w-0 gap-2 text-sm">
          <label htmlFor={hostFieldId}>{t(p + 'host')}</label>
          <Select items={hostOptions} value={hostId} disabled={state.busy} onValueChange={value => setHostId(value ?? '')}>
            <SelectTrigger id={hostFieldId} className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{hostOptions.map(item => <SelectItem key={item.value} value={item.value} disabled={item.disabled}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {host && host.billing.enabled !== false && <div className="space-y-1" role="status">
          {estimate !== null && <p className="text-sm">{t(p + 'estimate', { credits: estimate })}</p>}
          <p className="text-xs text-muted-foreground">{t(p + 'rates', { cpu: host.billing.cpu_credits_per_core_hour, memory: host.billing.memory_credits_per_gib_hour })}</p>
        </div>}
        {issue && <p role="alert" className="text-sm text-destructive">{t(p + 'errors.' + issue, { defaultValue: t(p + 'errors.unavailable') })}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={state.busy} onClick={onClose}>{t(p + 'close')}</Button>
          <Button type="submit" disabled={!state.canCreate || !spec || !host || !isEnvironmentName(name.trim())}>{state.busy && <Spinner className="size-4" />}{t(p + 'create')}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}
