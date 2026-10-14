import { isChatModel } from '@monkeyai/protocol/models'
import { ConnectorDependencies } from './ConnectorDependencies'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SparklesIcon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import type { RemovedSkill } from '@monkeyai/protocol'
import { useSettings, type Expert, type ModelListing, type ServerExpert } from '@/features/settings/store'
import { useLocalizedConfig } from '@/features/settings/useLocalized'
import { indexSkills } from '@/features/settings/skill-library'
import { useAuth } from '@/entities/account/store'
import { resourceSharingSummary, resourceCategory } from '@/features/settings/resources'
import { resourceSearchText } from '@/features/settings/localized'
import { useResourceLibrary, type ResourceLibraryEntry } from '@/features/settings/resource-library'
import { ResourceGroup } from '../ResourceGroup'
import { TagBadges } from '../TagFilter'
import { ResourceActions, ResourceDeleteDialog, ResourceDialog } from '../ResourceEditor'
import { ResourceCreateButton, ResourceList, ResourcePage, ResourceRow } from '../ResourceList'
import { ExpertDetails } from '../ResourceItems'
import { SectionHint, SectionLoading, useSettingsData } from '../shared'
import { ResourceSharingDialog } from './ResourceSharingDialog'
import { ServerExpertDialog } from './ServerExpertDialog'

const FOLLOW = '__default__'

type ExpertEntry = { kind: 'server'; expert: ServerExpert } | { kind: 'local'; expert: Expert }

export function ExpertsSection() {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const { config, loading, error } = useSettingsData()
  const save = useSettings((s) => s.saveExperts)
  const [editing, setEditing] = useState<{ expert: Expert | null } | null>(null)
  const [deleting, setDeleting] = useState<Expert | null>(null)
  const [serverEditing, setServerEditing] = useState<{ id: string | null } | null>(null)
  const [serverDeleting, setServerDeleting] = useState<ServerExpert | null>(null)
  const [sharingId, setSharingId] = useState<string | null>(null)
  const sharing = config?.server.experts.find((expert) => expert.id === sharingId && expert.ownership_type === 'user' && expert.user?.id === userId)
  useEffect(() => {
    if (sharingId && config && !sharing) setSharingId(null)
  }, [sharingId, config, sharing])
  const [viewingId, setViewingId] = useState<string | null>(null)
  const entries = useMemo<ResourceLibraryEntry<ExpertEntry>[]>(() => [
    ...(config?.server.experts ?? []).map(expert => ({ id: 'server/' + expert.id, name: expert.name, category: resourceCategory(expert, userId), search: [resourceSearchText(expert), expert.prompt, expert.user?.name].filter(Boolean).join(' '), tags: expert.tags, value: { kind: 'server' as const, expert } })),
    ...(config?.experts ?? []).filter(expert => expert.source !== 'server').map(expert => ({ id: 'local/' + expert.id, name: expert.name, category: resourceCategory(expert, userId), search: expert.description + ' ' + expert.prompt, value: { kind: 'local' as const, expert } })),
  ], [config?.server.experts, config?.experts, userId])
  const library = useResourceLibrary(entries)
  const category = library.category
  const getTags = useSettings(s => s.getExpertTags)
  const viewing = config?.server.experts.find(expert => expert.id === viewingId)
  if (loading && !config) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const experts = config.experts.filter((expert) => expert.source !== 'server')
  const missingSkillsText = (missing?: RemovedSkill[]) => {
    if (!missing?.length) return undefined
    const names = missing.flatMap(skill => skill.name ? [skill.name] : [])
    return names.length === missing.length ? t('settings.experts.missingSkills', { names: names.join('、') }) : t('settings.experts.missingSkillsCount', { count: missing.length })
  }
  const users = experts.filter((expert) => expert.source === 'user')
  const persist = (list: Expert[]) => save(list.map(({ source: _source, scope: _scope, origin: _origin, ...expert }) => expert))
  return (
    <ResourcePage>
      <ResourceGroup library={library} searchLabel={t('settings.experts.search')} loadTags={getTags}
        actions={category === 'mine' && <>
          <Button size="sm" variant="outline" onClick={() => setEditing({ expert: null })}>{t('settings.experts.addLocal')}</Button>
          <ResourceCreateButton label={t('settings.experts.addTitle')} onClick={() => setServerEditing({ id: null })} />
        </>}>
        <ResourceList label={t('settings.sections.experts')} empty={!library.total}>
          {library.visible.map(({ id, value }) => {
            const expert = value.expert
            if (value.kind === 'server') return <ResourceRow key={id} icon={SparklesIcon} image={{ kind: 'expert', id: value.expert.id, path: value.expert.avatar_path }} name={expert.name} description={expert.description || expert.prompt.slice(0, 120)} user={expert.user ?? null}
              badges={<>
                {!value.expert.available && <Badge variant="outline">{t('settings.experts.unavailable')}</Badge>}
                {category === 'team' && <TagBadges tags={value.expert.tags ?? []} onSelect={id => library.changeTags([id])} />}
              </>}
              metadata={resourceSharingSummary(expert, t)}
              onOpen={() => category === 'mine' ? setServerEditing({ id: expert.id }) : setViewingId(expert.id)}
              actions={category === 'mine' && <ResourceActions name={expert.name} onEdit={() => setServerEditing({ id: expert.id })} onShare={() => setSharingId(expert.id)} onDelete={() => setServerDeleting(value.expert)} />}
            />
            const local = value.expert
            const editable = category === 'mine' && local.source === 'user'
            return <ResourceRow key={id} icon={SparklesIcon} name={local.name} description={local.description || local.prompt.slice(0, 120)}
              badges={<Badge variant="outline">{t('settings.experts.local')}</Badge>}
              metadata={missingSkillsText(config.expertMissingSkills?.[local.id]) ?? (config.expertIssues[local.id] ? t('settings.experts.dependenciesUnavailable') : undefined)}
              onOpen={editable ? () => setEditing({ expert: local }) : undefined}
              actions={editable && <ResourceActions name={local.name} onEdit={() => setEditing({ expert: local })} onDelete={() => setDeleting(local)} />}
            />
          })}
        </ResourceList>
      </ResourceGroup>
      {viewing && <ExpertDetails key={viewing.id + ':' + viewing.version} expert={viewing} onClose={() => setViewingId(null)} />}
      {sharing && <ResourceSharingDialog key={sharing.id} resource={{ kind: 'expert', id: sharing.id, name: sharing.name }} onClose={() => setSharingId(null)} />}
      {serverEditing && <ServerExpertDialog key={serverEditing.id ?? 'new'} id={serverEditing.id} onClose={() => setServerEditing(null)} />}
      {serverDeleting && <ResourceDeleteDialog key={serverDeleting.id} kind="expert" item={serverDeleting} onClose={() => setServerDeleting(null)} />}
      {editing && (
        <ExpertDialog
          key={editing.expert?.id ?? 'new'}
          expert={editing.expert}
          existing={config.experts.map((expert) => expert.id)}
          models={config.models.all.filter(isChatModel)}
          onClose={() => setEditing(null)}
          onSave={(expert) => persist([...users.filter((item) => item.id !== expert.id), { ...expert, source: 'user' }])}
        />
      )}
      {deleting && (
        <ResourceDialog
          title={t('settings.resources.deleteTitle', { name: deleting.name })}
          description={t('settings.experts.deleteDesc')}
          destructive
          onClose={() => setDeleting(null)}
          onSave={() => persist(users.filter((item) => item.id !== deleting.id))}
        />
      )}
    </ResourcePage>
  )
}

function ExpertDialog({
  expert,
  existing,
  models,
  onClose,
  onSave,
}: {
  expert: Expert | null
  existing: string[]
  models: ModelListing[]
  onClose: () => void
  onSave: (expert: Omit<Expert, 'source'>) => Promise<void>
}) {
  const { t } = useTranslation()
  const catalog = useLocalizedConfig()
  const [form, setForm] = useState<Omit<Expert, 'source'>>(expert ?? { id: '', name: '', description: '', prompt: '', skill_ids: [], rule_ids: [], builtin_tools: {}, connectors: [], default_model: '' })
  const isNew = expert === null
  const id = form.id.trim().toLowerCase()
  const idOk = /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) && (!isNew || !existing.includes(id))
  const valid = idOk && Boolean(form.name.trim() && form.prompt.trim())
  const modelItems = { [FOLLOW]: t('settings.experts.followDefault'), ...Object.fromEntries(models.map((model) => [model.id, model.display_name])) }
  return (
    <ResourceDialog
      title={t(isNew ? 'settings.experts.addLocal' : 'settings.experts.editLocal')}
      successText={t('settings.common.savedNextSession')}
      onClose={onClose}
      valid={valid}
      onSave={() => onSave({ ...form, id })}
    >
      <div className="grid grid-cols-2 gap-4">
        <Field>
          <FieldLabel htmlFor="e-id">{t('settings.experts.name')}</FieldLabel>
          <Input
            id="e-id"
            value={form.id}
            placeholder={t('settings.experts.namePlaceholder')}
            disabled={!isNew}
            aria-invalid={form.id !== '' && !idOk ? true : undefined}
            onChange={(e) => setForm({ ...form, id: e.target.value })}
          />
          <FieldDescription>{t('settings.experts.nameHint')}</FieldDescription>
          {form.id !== '' && !idOk && (
            <p role="alert" className="text-xs text-destructive">
              {t('settings.experts.nameInvalid')}
            </p>
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor="e-name">{t('settings.experts.displayName')}</FieldLabel>
          <Input id="e-name" value={form.name} placeholder={t('settings.experts.displayNamePlaceholder')} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="e-desc">{t('settings.experts.description')}</FieldLabel>
        <Input
          id="e-desc"
          value={form.description}
          placeholder={t('settings.experts.descriptionPlaceholder')}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="e-model">{t('settings.experts.defaultModel')}</FieldLabel>
        <Select items={modelItems} value={form.default_model || FOLLOW} onValueChange={(v) => setForm({ ...form, default_model: v && v !== FOLLOW ? String(v) : '' })}>
          <SelectTrigger id="e-model">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(modelItems).map(([k, label]) => (
              <SelectItem key={k} value={k}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field>
        <FieldLabel htmlFor="e-prompt">{t('settings.experts.systemPrompt')}</FieldLabel>
        <Textarea
          id="e-prompt"
          value={form.prompt}
          placeholder={t('settings.experts.systemPromptPlaceholder')}
          rows={8}
          onChange={(e) => setForm({ ...form, prompt: e.target.value })}
        />
        <FieldDescription>{t('settings.experts.systemPromptHint')}</FieldDescription>
      </Field>
      {(['whitelist', 'blacklist'] as const).map(key => <Field key={key}>
        <FieldLabel htmlFor={'e-' + key}>{t('settings.liveResources.' + key)}</FieldLabel>
        <ToolNamesInput id={'e-' + key} names={form.builtin_tools[key] ?? []} change={names => setForm({ ...form, builtin_tools: { ...form.builtin_tools, [key]: names } })} />
        {key === 'whitelist' && <FieldDescription>{t('settings.liveResources.filterHint')}</FieldDescription>}
      </Field>)}
      <ExpertChoices title={t('settings.liveResources.kinds.skill')} items={catalog ? indexSkills(catalog).map(s => ({ id: s.id, name: s.name })) : []} selected={form.skill_ids} change={skill_ids => setForm({ ...form, skill_ids })}
        unavailable={expert ? catalog?.expertMissingSkills?.[expert.id] : undefined} />
      <ExpertChoices title={t('settings.liveResources.rules')} items={[...(catalog?.server.rules ?? []), ...(catalog?.rules ? [{ id: 'local/my-rules', name: t('settings.liveResources.myRule') }] : [])]} selected={form.rule_ids} change={rule_ids => setForm({ ...form, rule_ids })} />
      <ConnectorDependencies items={catalog?.server.connectors ?? []} value={form.connectors} onChange={connectors => setForm({ ...form, connectors })} />
    </ResourceDialog>
  )
}

function ToolNamesInput({ id, names, change }: { id: string; names: string[]; change: (names: string[]) => void }) {
  const [text, setText] = useState(names.join(', '))
  return <Input id={id} value={text} onChange={event => { setText(event.target.value); change(event.target.value.split(',').map(n => n.trim()).filter(Boolean)) }} />
}

function ExpertChoices({ title, items, selected, change, unavailable }: { title: string; items: { id: string; name: string }[]; selected: string[]; change: (ids: string[]) => void; unavailable?: RemovedSkill[] }) {
  const { t } = useTranslation()
  // 已确认删除的依赖只剩 ID：显示记下的名称并标明不可用，方便取消勾选
  const choices: { id: string; name: string; missing?: boolean }[] = [...items, ...selected.filter(id => !items.some(item => item.id === id)).map(id => {
    const missing = unavailable?.find(skill => skill.id === id)
    return { id, name: missing ? missing.name ?? String(t('settings.experts.unknownSkill')) : id, missing: Boolean(missing) }
  })]
  return <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">{title}</legend>
    <div className="max-h-36 overflow-y-auto space-y-2">{choices.map(item => <label key={item.id} className="flex items-center gap-2 text-sm">
      <Checkbox checked={selected.includes(item.id)} onCheckedChange={checked => change(checked ? [...selected, item.id] : selected.filter(id => id !== item.id))} />{item.name}
      {item.missing && <Badge variant="outline">{t('settings.experts.missingSkill')}</Badge>}
    </label>)}</div>
  </fieldset>
}
