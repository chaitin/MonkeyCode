import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SparklesIcon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { useSettings, type Expert, type ModelListing, type ServerExpert } from '@/features/settings/store'
import { useAuth } from '@/features/auth/store'
import { groupResources, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { ResourceGroup } from '../ResourceGroup'
import { ResourceActions, ResourceDeleteDialog, ResourceDialog } from '../ResourceEditor'
import { ResourceCreateButton, ResourceList, ResourcePage, ResourceRow } from '../ResourceList'
import { ExpertItems } from '../ResourceItems'
import { SectionHint, SectionLoading, useSettingsData } from '../shared'
import { ResourceSharingDialog } from './ResourceSharingDialog'
import { ServerExpertDialog } from './ServerExpertDialog'

const FOLLOW = '__default__'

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
  const sharing = config?.server.experts.find((expert) => expert.id === sharingId && expert.ownership_type === 'user' && expert.owner_user_id === userId)
  useEffect(() => {
    if (sharingId && config && !sharing) setSharingId(null)
  }, [sharingId, config, sharing])
  if (loading && !config) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const experts = config.experts.filter((expert) => expert.source !== 'server')
  const users = experts.filter((expert) => expert.source === 'user')
  const localGroups = groupResources(experts, userId),
    serverGroups = groupResources(config.server.experts, userId)
  const persist = (list: Expert[]) => save(list.map(({ source: _source, ...expert }) => expert))
  return (
    <ResourcePage>
      {RESOURCE_CATEGORIES.map((category) => (
        <ResourceGroup
          key={category}
          category={category}
          empty={localGroups[category].length + serverGroups[category].length === 0}
          actions={category === 'mine' && (
            <>
              <Button size="sm" variant="outline" onClick={() => setEditing({ expert: null })}>{t('settings.experts.addLocal')}</Button>
              <ResourceCreateButton label={t('settings.experts.addTitle')} onClick={() => setServerEditing({ id: null })} />
            </>
          )}
        >
          <ResourceList>
            <ExpertItems
              items={serverGroups[category]}
              onOpen={category === 'mine' ? (expert) => setServerEditing({ id: expert.id }) : undefined}
              actions={category === 'mine' ? (expert) => (
                <ResourceActions
                  name={expert.name}
                  onEdit={() => setServerEditing({ id: expert.id })}
                  onShare={() => setSharingId(expert.id)}
                  onDelete={() => setServerDeleting(expert)}
                />
              ) : undefined}
            />
            {localGroups[category].map((expert) => {
              const editable = category === 'mine' && expert.source === 'user'
              return (
                <ResourceRow
                  key={expert.source + '-' + expert.id}
                  icon={SparklesIcon}
                  name={expert.name}
                  description={expert.description || expert.prompt.slice(0, 120)}
                  badges={<Badge variant="outline">{t(expert.source === 'builtin' ? 'settings.experts.builtin' : 'settings.experts.local')}</Badge>}
                  onOpen={editable ? () => setEditing({ expert }) : undefined}
                  actions={editable && <ResourceActions name={expert.name} onEdit={() => setEditing({ expert })} onDelete={() => setDeleting(expert)} />}
                />
              )
            })}
          </ResourceList>
        </ResourceGroup>
      ))}
      {sharing && <ResourceSharingDialog key={sharing.id} resource={{ kind: 'expert', id: sharing.id, name: sharing.name }} onClose={() => setSharingId(null)} />}
      {serverEditing && <ServerExpertDialog key={serverEditing.id ?? 'new'} id={serverEditing.id} onClose={() => setServerEditing(null)} />}
      {serverDeleting && <ResourceDeleteDialog key={serverDeleting.id} kind="expert" item={serverDeleting} onClose={() => setServerDeleting(null)} />}
      {editing && (
        <ExpertDialog
          key={editing.expert?.id ?? 'new'}
          expert={editing.expert}
          existing={config.experts.map((expert) => expert.id)}
          models={config.models.all}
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
  const [form, setForm] = useState<Omit<Expert, 'source'>>(expert ?? { id: '', name: '', description: '', prompt: '', skills: [], tools: [], mcp_tools: [], model: '' })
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
        <Select items={modelItems} value={form.model || FOLLOW} onValueChange={(v) => setForm({ ...form, model: v && v !== FOLLOW ? String(v) : '' })}>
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
    </ResourceDialog>
  )
}
