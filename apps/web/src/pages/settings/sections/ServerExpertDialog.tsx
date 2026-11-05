/**
 * [INPUT]: 依赖专家详情与保存接口、本地化资源目录、头像字段及连接器依赖编辑器。
 * [OUTPUT]: 导出 ServerExpertDialog，创建或编辑个人专家，创建成功后通知列表。
 * [POS]: 专家分区的服务端表单；按版本保存头像、角色设定和资源依赖，编辑时仅提交变化字段。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ConnectorDependencies } from './ConnectorDependencies'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isChatModel } from '@monkeyai/protocol/models'
import type { ConnectorDependency, LocalizedText, ResourceOwnership, UserExpertInput } from '@monkeyai/protocol'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { useAuth } from '@/entities/account/store'
import { useSettings } from '@/features/settings/store'
import { useLocalizedConfig } from '@/features/settings/useLocalized'
import { resourceCategory } from '@/features/settings/resources'
import { localizedNameWithSlug, skillSlug } from '@/features/settings/localized'
import { ListFind, listFindText, listMatches } from './ListFind'
import { ResourceDialog, useResourceDetail } from '../ResourceEditor'
import { ExpertAvatarField } from './ExpertAvatarField'

const FOLLOW = '__default__'
interface ExpertForm {
  name: string
  description: string
  prompt: string
  model: string
  rules: string[]
  skills: string[]
  connectors: ConnectorDependency[]
}
type Choice = { id: string; label: string; search: string }
type ChoiceSource = ResourceOwnership & LocalizedText & { id: string; name: string; description?: string; command_name?: string | null }

type ExpertDialogProps = { id: string | null; onCreated?: () => void; onClose: () => void }

export function ServerExpertDialog(props: ExpertDialogProps) {
  const accountKey = useAuth(s => [s.account?.user.id, s.account?.server?.url].join('\n'))
  return <ServerExpertForm key={accountKey + ':' + (props.id ?? 'new')} {...props} />
}

function ServerExpertForm({ id, onCreated, onClose }: ExpertDialogProps) {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const config = useLocalizedConfig()
  const save = useSettings((s) => s.saveResource)
  const state = useResourceDetail('expert', id)
  const [avatar, setAvatar] = useState<string | null>()
  const [preparingAvatar, setPreparingAvatar] = useState(false)
  const [form, setForm] = useState<ExpertForm>({ name: '', description: '', prompt: '', model: '', rules: [], skills: [], connectors: [] })
  useEffect(() => {
    if (!state.detail) return
    const expert = state.detail.resource
    setAvatar(undefined)
    setPreparingAvatar(false)
    setForm({ name: expert.name, description: expert.description ?? '', prompt: expert.prompt ?? '', model: expert.default_model_id ?? '', rules: expert.rule_ids ?? [], skills: expert.skill_ids ?? [], connectors: expert.connectors ?? [] })
  }, [state.detail])

  /** slugOf：显示名被翻译时补进括号的原始标识；规则没有，技能用命令名 */
  function choices(items: ChoiceSource[], slugOf?: (item: ChoiceSource) => string): Choice[] {
    const counts = new Map<string, number>()
    for (const item of items) counts.set(item.name, (counts.get(item.name) ?? 0) + 1)
    return items.map((item) => ({
      id: item.id,
      label: [localizedNameWithSlug(item, slugOf?.(item)), t('settings.resources.categories.' + resourceCategory(item, userId)), (counts.get(item.name) ?? 0) > 1 ? item.id.slice(0, 8) : ''].filter(Boolean).join(' · '),
      search: listFindText(item),
    }))
  }
  const modelItems: Record<string, string> = { [FOLLOW]: t('settings.experts.followDefault') }
  for (const item of choices((config?.models.all ?? []).filter(isChatModel).map((model) => ({ ...model, name: model.display_name })))) modelItems[item.id] = item.label
  if (form.model && !modelItems[form.model]) modelItems[form.model] = t('settings.experts.unavailableDependency', { id: form.model })

  async function saveExpert() {
    const original = state.detail?.resource
    const input: UserExpertInput = { name: form.name }
    if (avatar !== undefined) input.avatar = avatar
    if (!original || form.description !== (original.description ?? '')) input.description = form.description
    if (!original || form.prompt !== (original.prompt ?? '')) input.prompt = form.prompt
    if (!original || form.model !== (original.default_model_id ?? '')) input.default_model_id = form.model || null
    if (!original || JSON.stringify(form.rules) !== JSON.stringify(original.rule_ids ?? [])) input.rule_ids = form.rules
    if (!original || JSON.stringify(form.skills) !== JSON.stringify(original.skill_ids ?? [])) input.skill_ids = form.skills
    if (!original || JSON.stringify(form.connectors) !== JSON.stringify(original.connectors ?? [])) input.connectors = form.connectors
    return save('expert', input, id ?? undefined, state.detail?.etag)
  }

  return (
    <ResourceDialog
      className="sm:max-w-5xl"
      title={t(id ? 'settings.experts.editServer' : 'settings.experts.addTitle')}
      description={t(id ? 'settings.experts.serverHint' : 'settings.experts.createHint')}
      successText={t('settings.common.savedNextSession')}
      onClose={onClose}
      onSaved={id ? undefined : onCreated}
      loading={state.loading}
      error={state.error}
      reload={id ? state.reload : undefined}
      valid={!preparingAvatar && Boolean(form.name.trim() && form.prompt.trim()) && (!id || Boolean(state.detail))}
      onSave={saveExpert}
    >
      <ExpertAvatarField key={state.detail?.etag ?? 'new'} id={id} path={state.detail?.resource.avatar_path} value={avatar} onChange={setAvatar} onBusy={setPreparingAvatar} />
      <Field>
        <FieldLabel htmlFor="server-expert-name">{t('settings.experts.displayName')}</FieldLabel>
        <Input id="server-expert-name" value={form.name} maxLength={200} required onChange={(event) => setForm({ ...form, name: event.target.value })} />
      </Field>
      <Field>
        <FieldLabel htmlFor="server-expert-description">{t('settings.experts.description')}</FieldLabel>
        <Input id="server-expert-description" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />
      </Field>
      <Field>
        <FieldLabel htmlFor="server-expert-model">{t('settings.experts.defaultModel')}</FieldLabel>
        <Select items={modelItems} value={form.model || FOLLOW} onValueChange={(value) => setForm({ ...form, model: value && value !== FOLLOW ? String(value) : '' })}>
          <SelectTrigger id="server-expert-model"><SelectValue /></SelectTrigger>
          <SelectContent>{Object.entries(modelItems).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
        </Select>
      </Field>
      <Field>
        <FieldLabel htmlFor="server-expert-prompt">{t('settings.experts.systemPrompt')}</FieldLabel>
        <Textarea id="server-expert-prompt" value={form.prompt} rows={7} required onChange={(event) => setForm({ ...form, prompt: event.target.value })} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="min-w-0 space-y-4">
          <DependencyPicker label={t('settings.sections.rules')} findLabel={t('settings.experts.findRules')} prefix="expert-rule" items={choices(config?.server.rules ?? [])} selected={form.rules} onChange={(rules) => setForm({ ...form, rules })} />
          <ConnectorDependencies items={config?.server.connectors ?? []} value={form.connectors} onChange={connectors => setForm({ ...form, connectors })} />
        </div>
        <div className="relative min-w-0">
          <div className="h-full sm:absolute sm:inset-0">
            <DependencyPicker fill label={t('settings.sections.skills')} findLabel={t('settings.experts.findSkills')} prefix="expert-skill" items={choices(config?.server.skills ?? [], skillSlug)} selected={form.skills} onChange={(skills) => setForm({ ...form, skills })} />
          </div>
        </div>
      </div>
      <FieldDescription>{t('settings.experts.dependenciesHint')}</FieldDescription>
    </ResourceDialog>
  )
}

function DependencyPicker({ label, findLabel, prefix, items, selected, onChange, fill = false }: { label: string; findLabel: string; prefix: string; items: Choice[]; selected: string[]; onChange: (ids: string[]) => void; fill?: boolean }) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const choices = [...items]
  for (const id of selected) if (!choices.some((item) => item.id === id)) choices.push({ id, label: t('settings.experts.unavailableDependency', { id }), search: id })
  const visible = choices.filter((item) => listMatches(query, item.search))
  const list = <div className={(fill ? 'min-h-0 flex-1 ' : 'max-h-40 ') + 'space-y-2 overflow-y-auto rounded-md border p-3'}>
    {visible.map((item) => (
      <label key={item.id} className="flex items-start gap-3 text-sm">
        <Checkbox id={prefix + '-' + item.id} aria-label={item.label} checked={selected.includes(item.id)} onCheckedChange={(checked) => onChange(checked ? [...new Set([...selected, item.id])] : selected.filter((id) => id !== item.id))} />
        <span className="min-w-0 break-words">{item.label}</span>
      </label>
    ))}
    {!visible.length && <p className="text-xs text-muted-foreground">{t('settings.experts.findNoMatches')}</p>}
  </div>
  const header = <div className="flex items-center justify-between gap-2">
    <div className="text-sm font-medium">{label}</div>
    {choices.length > 0 && <ListFind label={findLabel} query={query} onChange={setQuery} matches={visible.length} total={choices.length} />}
  </div>
  if (!fill) return (
    <fieldset aria-label={label} className="min-w-0 space-y-2">
      {header}
      {choices.length ? list : <p className="text-xs text-muted-foreground">{t('settings.experts.noDependencies')}</p>}
    </fieldset>
  )
  return (
    <fieldset aria-label={label} className="flex h-full min-h-0 flex-col gap-2">
      <div className="shrink-0">{header}</div>
      {choices.length ? list : <div className="min-h-0 flex-1 rounded-md border p-3"><p className="text-xs text-muted-foreground">{t('settings.experts.noDependencies')}</p></div>}
    </fieldset>
  )
}
