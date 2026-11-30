/**
 * [INPUT]: 读取账号规格、镜像目录和授权宿主报价。使用积分格式器、共享 Select 与幂等申请入口。
 * [OUTPUT]: 提交所选规格和镜像，展示整小时估价。架构冲突可换镜像或宿主。配置未就绪时重查原镜像，旧申请待确认时提供恢复与另建入口。
 * [POS]: 设备页两个申请入口共用此表单。字段标题提供选择框的无障碍名称，选择框负责展开菜单。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { environmentHourlyEstimate, isEnvironmentName, type EnvironmentHost, type EnvironmentImage, type EnvironmentResult } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Input } from '@monkeyai/ui/components/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import type { CloudComputersState } from '@/features/settings/useCloudComputers'
import { formatCredits } from '@/features/billing/format'
import type { EnvironmentClient } from '@/services/environments'

const fieldTriggerClass = 'w-full min-w-0 *:data-[slot=select-value]:block *:data-[slot=select-value]:truncate'

export function CloudComputerCreate({ state, client, onClose }: { state: CloudComputersState; client: EnvironmentClient; onClose(): void }) {
  const { t, i18n } = useTranslation()
  const p = 'settings.cloudComputers.'
  const nameErrorId = useId()
  const specLabelId = useId()
  const imageLabelId = useId()
  const hostLabelId = useId()
  const [name, setName] = useState('')
  const [choice, setChoice] = useState('')
  const [hostId, setHostId] = useState('')
  const [hosts, setHosts] = useState<EnvironmentHost[]>([])
  const [hostError, setHostError] = useState('')
  const [images, setImages] = useState<EnvironmentResult<EnvironmentImage[] | null> | null>(null)
  const [imageId, setImageId] = useState<string | null>(null)
  const [imageRevision, reloadImages] = useState(0)
  useEffect(() => {
    if (state.actionIssue && ['specification_changed', 'specification_unavailable'].includes(state.actionIssue.code)) setChoice('')
    if (state.actionIssue && !state.actionIssue.uncertain && ['configuration_unavailable', 'image_unavailable', 'image_architecture_mismatch'].includes(state.actionIssue.code)) {
      // --- 镜像下架要求重选。架构冲突允许只换宿主，配置错误也可能来自 runtime。 ---
      if (state.actionIssue.code === 'image_unavailable') setImageId('')
      setImages(null)
      reloadImages(value => value + 1)
    }
  }, [state.actionIssue])
  useEffect(() => {
    let active = true
    void client.images().then(result => { if (active) setImages(result) }).catch(() => {
      if (active) setImages({ data: null, error: { code: 'images_load_failed', uncertain: false } })
    })
    return () => { active = false }
  }, [client, imageRevision])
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
  const catalog = images?.data?.filter(item => item.architectures.length > 0)
  const image = imageId === null
    ? catalog?.find(item => item.is_default) ?? (catalog?.length === 1 ? catalog[0] : undefined)
    : catalog?.find(item => item.id === imageId)
  // --- 仅首次探测缺少接口时沿用旧创建。已要求重选时不能悄悄换成默认镜像。 ---
  const omitImage = images?.data === null && !images.error && imageId === null
  const incompatible = !!(image && hostId && host?.architecture && !image.architectures.includes(host.architecture))
  const imageOptions = (catalog ?? []).map(item => ({
    value: item.id, label: item.is_default ? t(p + 'defaultImage', { name: item.display_name }) : item.display_name,
  }))
  const specOptions = state.specifications.map(item => ({
    value: item.id + '/' + item.version,
    label: t(p + 'resources', { cpu: item.cpu_millis / 1000, memory: item.memory_bytes / 1024 ** 3 }),
  }))
  const hostOptions = [
    { value: '', label: t(p + 'autoHost'), disabled: false },
    ...hosts.map(item => ({ value: item.id, label: (item.name || item.id) + ' · ' + item.architecture, disabled: !item.available })),
  ]
  const estimate = spec && host ? environmentHourlyEstimate(spec, host.billing) : null
  let imageIssue = ''
  if (images?.data === null && !omitImage) {
    const code = images.error?.code
    imageIssue = code === 'auth_required' || code === 'permission_denied' ? code : 'images_load_failed'
  } else if (catalog?.length === 0) imageIssue = 'no_images'
  const missingSelection = imageId && catalog && !image
  const issue = imageIssue || hostError || state.catalogError || (missingSelection ? 'image_unavailable' : incompatible ? 'image_architecture_mismatch' : state.actionIssue?.code)
  const rejectedPlacement = state.actionIssue?.code === 'image_architecture_mismatch' && !state.actionIssue.uncertain
  const canSubmit = state.canCreate && spec && host && (omitImage || image) && !incompatible && !rejectedPlacement && isEnvironmentName(name.trim())
  const submit = async () => {
    if (!canSubmit) return
    if (image) setImageId(image.id)
    const ok = await state.change({ action: 'create', name: name.trim(), specification_id: spec.id, specification_version: spec.version,
      ...(image ? { image_id: image.id } : {}), ...(hostId ? { host_id: hostId } : {}) })
    if (ok) onClose()
  }
  const invalidName = !!name && !isEnvironmentName(name.trim())
  return <Dialog open onOpenChange={value => { if (!value && !state.busy) onClose() }}>
    <DialogContent className="max-h-[85vh] sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{t(p + 'create')}</DialogTitle>
        <DialogDescription>{state.legacyCreateName
          ? t(p + 'legacyCreateHint', { name: state.legacyCreateName }) : t(p + 'createHint')}</DialogDescription>
      </DialogHeader>
      {state.legacyCreateName ? <DialogFooter>
        <Button variant="outline" disabled={state.busy} onClick={onClose}>{t(p + 'close')}</Button>
        <Button variant="outline" disabled={!state.canCreate} onClick={async () => { if (await state.resolveLegacyCreate('separate')) onClose() }}>{t(p + 'createSeparate')}</Button>
        <Button disabled={!state.canChange} onClick={async () => { if (await state.resolveLegacyCreate('recover')) onClose() }}>{t(p + 'recoverCreate')}</Button>
      </DialogFooter> : <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void submit() }}>
        <label className="grid gap-2 text-sm">{t(p + 'name')}
          <Input dir="auto" aria-invalid={invalidName} aria-describedby={invalidName ? nameErrorId : undefined} value={name} autoFocus disabled={state.busy} onChange={event => setName(event.target.value)} />
        </label>
        {invalidName && <p id={nameErrorId} className="text-sm text-destructive">{t('settings.devices.invalidName')}</p>}
        <div className="grid min-w-0 gap-2 text-sm">
          <span id={specLabelId}>{t(p + 'spec')}</span>
          <Select items={specOptions} value={spec ? choice : null} disabled={state.busy} onValueChange={value => setChoice(value ?? '')}>
            <SelectTrigger aria-labelledby={specLabelId} className={fieldTriggerClass}><SelectValue placeholder={t(p + 'chooseSpec')} /></SelectTrigger>
            <SelectContent>{specOptions.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {catalog && catalog.length > 0 && <div className="grid min-w-0 gap-2 text-sm">
          <span id={imageLabelId}>{t(p + 'image')}</span>
          <Select items={imageOptions} value={image?.id ?? null} disabled={state.busy} onValueChange={value => { setImageId(value ?? ''); state.clearActionIssue() }}>
            <SelectTrigger aria-labelledby={imageLabelId} className={fieldTriggerClass} title={image?.display_name}><SelectValue placeholder={t(p + 'chooseImage')} /></SelectTrigger>
            <SelectContent>{imageOptions.map(item => <SelectItem key={item.value} value={item.value}><span className="min-w-0 whitespace-normal break-all">{item.label}</span></SelectItem>)}</SelectContent>
          </Select>
        </div>}
        {!images && <p role="status" className="text-sm text-muted-foreground">{t(p + 'loadingImages')}</p>}
        <div className="grid min-w-0 gap-2 text-sm">
          <span id={hostLabelId}>{t(p + 'host')}</span>
          <Select items={hostOptions} value={hostId} disabled={state.busy} onValueChange={value => {
            const next = value ?? ''
            setHostId(next)
            if (rejectedPlacement && next !== hostId) state.clearActionIssue()
          }}>
            <SelectTrigger aria-labelledby={hostLabelId} className={fieldTriggerClass}><SelectValue /></SelectTrigger>
            <SelectContent>{hostOptions.map(item => <SelectItem key={item.value} value={item.value} disabled={item.disabled}><span className="min-w-0 whitespace-normal break-all">{item.label}</span></SelectItem>)}</SelectContent>
          </Select>
        </div>
        {host && host.billing.enabled !== false && <div className="space-y-1" role="status">
          {estimate !== null && <p className="text-sm">{t(p + 'estimate', { credits: formatCredits(estimate, i18n.language) })}</p>}
          <p className="text-xs text-muted-foreground">{t(p + 'rates', { cpu: formatCredits(host.billing.cpu_credits_per_core_hour, i18n.language), memory: formatCredits(host.billing.memory_credits_per_gib_hour, i18n.language) })}</p>
        </div>}
        {issue && <p role="alert" className="text-sm text-destructive">{t(p + 'errors.' + issue, { defaultValue: t(p + 'errors.unavailable') })}</p>}
        {imageIssue && <Button type="button" variant="outline" onClick={() => { setImages(null); reloadImages(value => value + 1) }}>{t(p + 'reloadImages')}</Button>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={state.busy} onClick={onClose}>{t(p + 'close')}</Button>
          <Button type="submit" disabled={!canSubmit}>{state.busy && <Spinner className="size-4" />}{t(p + 'create')}</Button>
        </DialogFooter>
      </form>}
    </DialogContent>
  </Dialog>
}
