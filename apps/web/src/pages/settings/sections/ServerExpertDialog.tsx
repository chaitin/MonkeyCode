import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ExpertProviderBinding, ResourceOwnership, UserExpertInput } from '@monkeyai/protocol'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { useAuth } from '@/features/auth/store'
import { useSettings } from '@/features/settings/store'
import { resourceCategory } from '@/features/settings/resources'
import { ResourceDialog, useResourceDetail } from '../ResourceEditor'

const FOLLOW = '__default__'
interface ExpertForm {
  name: string
  description: string
  prompt: string
  model: string
  rules: string[]
  skills: string[]
  providers: ExpertProviderBinding[]
}
type Choice = { id: string; label: string }

export function ServerExpertDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const config = useSettings((s) => s.config)
  const save = useSettings((s) => s.saveResource)
  const state = useResourceDetail('expert', id)
  const [form, setForm] = useState<ExpertForm>({ name: '', description: '', prompt: '', model: '', rules: [], skills: [], providers: [] })
  useEffect(() => {
    if (!state.detail) return
    const expert = state.detail.resource
    setForm({ name: expert.name, description: expert.description ?? '', prompt: expert.prompt ?? '', model: expert.default_model_id ?? '', rules: expert.rule_ids ?? [], skills: expert.skill_ids ?? [], providers: expert.providers ?? [] })
  }, [state.detail])

  function choices(items: (ResourceOwnership & { id: string; name: string })[]): Choice[] {
    const counts = new Map<string, number>()
    for (const item of items) counts.set(item.name, (counts.get(item.name) ?? 0) + 1)
    return items.map((item) => ({
      id: item.id,
      label: [item.name, t('settings.resources.categories.' + resourceCategory(item, userId)), (counts.get(item.name) ?? 0) > 1 ? item.id.slice(0, 8) : ''].filter(Boolean).join(' · '),
    }))
  }
  const modelItems: Record<string, string> = { [FOLLOW]: t('settings.experts.followDefault') }
  for (const item of choices((config?.models.all ?? []).map((model) => ({ ...model, name: model.display_name })))) modelItems[item.id] = item.label
  if (form.model && !modelItems[form.model]) modelItems[form.model] = t('settings.experts.unavailableDependency', { id: form.model })
  const providerChoices = new Map<string, Choice>()
  for (const connector of config?.server.connectors ?? []) {
    const previous = providerChoices.get(connector.provider_id)
    const label = connector.name + ' · ' + t('settings.tools.authStatus.' + connector.authorization_status, { defaultValue: connector.authorization_status })
    providerChoices.set(connector.provider_id, { id: connector.provider_id, label: previous ? previous.label + ' / ' + label : label })
  }

  async function saveExpert() {
    const original = state.detail?.resource
    const input: UserExpertInput = { name: form.name }
    if (!original || form.description !== (original.description ?? '')) input.description = form.description
    if (!original || form.prompt !== (original.prompt ?? '')) input.prompt = form.prompt
    if (!original || form.model !== (original.default_model_id ?? '')) input.default_model_id = form.model || null
    if (!original || JSON.stringify(form.rules) !== JSON.stringify(original.rule_ids ?? [])) input.rule_ids = form.rules
    if (!original || JSON.stringify(form.skills) !== JSON.stringify(original.skill_ids ?? [])) input.skill_ids = form.skills
    if (!original || JSON.stringify(form.providers) !== JSON.stringify(original.providers ?? [])) input.providers = form.providers
    return save('expert', input, id ?? undefined, state.detail?.etag)
  }

  return (
    <ResourceDialog
      title={t(id ? 'settings.experts.editServer' : 'settings.experts.addTitle')}
      description={t('settings.experts.serverHint')}
      successText={t('settings.common.savedNextSession')}
      onClose={onClose}
      loading={state.loading}
      error={state.error}
      reload={id ? state.reload : undefined}
      valid={Boolean(form.name.trim() && form.prompt.trim()) && (!id || Boolean(state.detail))}
      onSave={saveExpert}
    >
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
      <DependencyPicker label={t('settings.sections.rules')} prefix="expert-rule" items={choices(config?.server.rules ?? [])} selected={form.rules} onChange={(rules) => setForm({ ...form, rules })} />
      <DependencyPicker label={t('settings.sections.skills')} prefix="expert-skill" items={choices(config?.server.skills ?? [])} selected={form.skills} onChange={(skills) => setForm({ ...form, skills })} />
      <DependencyPicker
        label={t('settings.experts.toolServices')}
        prefix="expert-provider"
        items={[...providerChoices.values()]}
        selected={form.providers.map((provider) => provider.provider_id)}
        onChange={(ids) => setForm({ ...form, providers: ids.map((provider_id) => form.providers.find((provider) => provider.provider_id === provider_id) ?? { provider_id, required: true }) })}
      />
      <FieldDescription>{t('settings.experts.dependenciesHint')}</FieldDescription>
    </ResourceDialog>
  )
}

function DependencyPicker({ label, prefix, items, selected, onChange }: { label: string; prefix: string; items: Choice[]; selected: string[]; onChange: (ids: string[]) => void }) {
  const { t } = useTranslation()
  const choices = [...items]
  for (const id of selected) if (!choices.some((item) => item.id === id)) choices.push({ id, label: t('settings.experts.unavailableDependency', { id }) })
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm font-medium">{label}</legend>
      {choices.length ? (
        <div className="max-h-40 space-y-2 overflow-y-auto rounded-md border p-3">
          {choices.map((item) => (
            <label key={item.id} className="flex items-start gap-3 text-sm">
              <Checkbox id={prefix + '-' + item.id} aria-label={item.label} checked={selected.includes(item.id)} onCheckedChange={(checked) => onChange(checked ? [...new Set([...selected, item.id])] : selected.filter((id) => id !== item.id))} />
              <span className="min-w-0 break-words">{item.label}</span>
            </label>
          ))}
        </div>
      ) : <p className="text-xs text-muted-foreground">{t('settings.experts.noDependencies')}</p>}
    </fieldset>
  )
}
