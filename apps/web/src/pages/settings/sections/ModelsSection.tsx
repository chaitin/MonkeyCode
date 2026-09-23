import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AiBrain01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { Button } from '@monkeyai/ui/components/button'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Switch } from '@monkeyai/ui/components/switch'
import { isChatModel } from '@monkeyai/protocol/models'
import type { CatalogModelProtocol } from '@monkeyai/protocol'
import { useSettings, type ModelListing, type ModelType, type UserModel } from '@/features/settings/store'
import { useAuth } from '@/entities/account/store'
import { groupResources, resourceCategory } from '@/features/settings/resources'
import { useResourceLibrary } from '@/features/settings/resource-library'
import { ResourceGroup } from '../ResourceGroup'
import { ResourceActions, ResourceDetailsDialog, ResourceDialog } from '../ResourceEditor'
import { ResourceCreateButton, ResourceList, ResourcePage, ResourceRow } from '../ResourceList'
import { SectionHint, SectionLoading, useSettingsData } from '../shared'
import { ResourceSharingDialog } from './ResourceSharingDialog'

const TYPES: Record<CatalogModelProtocol, string> = { anthropic: 'Anthropic', openai_chat_completions: 'OpenAI Chat', openai_responses: 'OpenAI Responses', image_generation: 'Image' }

export function ModelsSection() {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const { config, loading, error } = useSettingsData()
  const remove = useSettings((s) => s.deleteModel)
  const [editing, setEditing] = useState<{ id: string | null } | null>(null)
  const [viewingId, setViewingId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<ModelListing | null>(null)
  const [sharingId, setSharingId] = useState<string | null>(null)
  useEffect(() => {
    if (sharingId && config && !config.models.all.some((model) => model.id === sharingId && model.source === 'mine')) setSharingId(null)
  }, [sharingId, config])
  const entries = useMemo(() => (config?.models.all ?? []).map(model => ({
    id: model.id, name: model.display_name, category: resourceCategory(model, userId),
    search: [model.model, TYPES[model.protocol], model.user?.name].filter(Boolean).join(' '), value: model,
  })), [config?.models.all, userId])
  const library = useResourceLibrary(entries)
  const category = library.category
  if (loading && !config) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const { all, status } = config.models
  const groups = groupResources(all, userId)
  const viewing = all.find((model) => model.id === viewingId)
  const sharingModel = groups.mine.find((model) => model.id === sharingId && model.source === 'mine')
  const nameCounts = new Map<string, number>()
  for (const model of all) nameCounts.set(model.display_name, (nameCounts.get(model.display_name) ?? 0) + 1)
  return (
    <ResourcePage>
      {status?.error && (
        <p role="alert" className="text-xs text-destructive">
          {status.error}
        </p>
      )}
      {!status?.keyPrefix && all.length > 0 && <p className="text-xs text-destructive">{t('settings.models.keyMissingHint')}</p>}
      <ResourceGroup library={library} searchLabel={t('settings.models.search')}
        actions={category === 'mine' && <ResourceCreateButton label={t('settings.models.addTitle')} disabled={!status} onClick={() => setEditing({ id: null })} />}>
        <ResourceList label={t('settings.sections.models')} empty={!library.total}>
          {library.visible.map(({ value: model }) => {
            // 生图模型留在目录里给生图这类模式用，能看能共享，但不能当对话模型编辑或选用
            const chat = isChatModel(model)
            const editable = category === 'mine' && model.source === 'mine' && chat
            const metadata = [
              chat ? TYPES[model.protocol] : t('settings.models.imageModel'),
              chat ? t('settings.models.contextSummary', { size: model.context_window_tokens.toLocaleString() }) : '',
              model.shared_users?.length ? t('settings.models.sharedWith', { count: model.shared_users.length }) : '',
              (nameCounts.get(model.display_name) ?? 0) > 1 ? model.id.slice(0, 8) : '',
            ].filter(Boolean).join(' · ')
            return <ResourceRow key={model.id} icon={AiBrain01Icon} name={model.display_name} metadata={metadata} user={model.user ?? null}
              onOpen={() => editable ? setEditing({ id: model.id }) : setViewingId(model.id)}
              actions={category === 'mine' && model.source === 'mine' && <ResourceActions name={model.display_name} onEdit={chat ? () => setEditing({ id: model.id }) : undefined} onShare={() => setSharingId(model.id)} onDelete={() => setDeleting(model)} />}
            />
          })}
        </ResourceList>
      </ResourceGroup>
      {sharingModel && (
        <ResourceSharingDialog key={sharingModel.id} resource={{ kind: 'model', id: sharingModel.id, name: sharingModel.display_name }} onClose={() => setSharingId(null)} />
      )}
      {editing && <ModelDialog key={editing.id ?? 'new'} id={editing.id} onClose={() => setEditing(null)} />}
      {viewing && <ModelDetails model={viewing} onClose={() => setViewingId(null)} />}
      {deleting && (
        <ResourceDialog
          title={t('settings.resources.deleteTitle', { name: deleting.display_name })}
          description={t('settings.resources.deleteHint')}
          destructive
          onClose={() => setDeleting(null)}
          onSave={() => remove(deleting.id)}
        />
      )}
    </ResourcePage>
  )
}

function ModelDetails({ model, onClose }: { model: ModelListing; onClose: () => void }) {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const fields = isChatModel(model)
    ? [
        [t('settings.models.type'), TYPES[model.protocol]],
        [t('settings.models.supportsImages'), t(model.supports_vision ? 'settings.models.supported' : 'settings.models.unsupported')],
        [t('settings.models.contextWindow'), model.context_window_tokens.toLocaleString()],
        [t('settings.models.maxOutput'), model.max_output_tokens.toLocaleString()],
      ]
    : [
        [t('settings.models.type'), TYPES[model.protocol]],
        [t('settings.models.usage'), t('settings.models.imageUsage')],
      ]
  return (
    <ResourceDetailsDialog title={model.display_name} description={t('settings.resources.categories.' + resourceCategory(model, userId))} onClose={onClose}>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 text-sm">
        {fields.map(([label, value]) => (
          <div key={label} className="space-y-1">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        {model.user?.name && (
          <div className="col-span-2 space-y-1">
            <dt className="text-xs text-muted-foreground">{t('settings.resources.creator')}</dt>
            <dd>{model.user.name}</dd>
          </div>
        )}
        <div className="col-span-2 space-y-1">
          <dt className="text-xs text-muted-foreground">{t('settings.models.resourceId')}</dt>
          <dd className="break-all font-mono text-xs">{model.id}</dd>
        </div>
      </dl>
    </ResourceDetailsDialog>
  )
}

function ModelDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useTranslation()
  const get = useSettings((s) => s.getModel),
    save = useSettings((s) => s.saveModel)
  const [model, setModel] = useState<UserModel | null>(null)
  const [loading, setLoading] = useState(Boolean(id)),
    [error, setError] = useState<unknown>(null),
    [retry, setRetry] = useState(0)
  const [name, setName] = useState(''),
    [upstream, setUpstream] = useState(''),
    [url, setUrl] = useState(''),
    [key, setKey] = useState('')
  const [protocol, setProtocol] = useState<ModelType>('openai_chat_completions')
  const [context, setContext] = useState(''),
    [output, setOutput] = useState(''),
    [vision, setVision] = useState(false)
  useEffect(() => {
    let active = true
    if (id) {
      setLoading(true)
      setError(null)
      void get(id)
        .then((value) => {
          if (!active) return
          setModel(value)
          setName(value.display_name)
          setUpstream(value.model_id)
          setProtocol(value.protocol)
          setUrl(value.base_url)
          setKey('')
          setContext(String(value.advanced_config.context_window_tokens))
          setOutput(String(value.advanced_config.max_output_tokens))
          setVision(value.advanced_config.supports_vision)
        })
        .catch((err) => {
          if (active) setError(err)
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    }
    return () => {
      active = false
    }
  }, [id, get, retry])
  let validUrl = false
  try {
    const u = new URL(url)
    validUrl = ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password
  } catch {
    /* input can be incomplete */
  }
  const valid = Boolean(
    name.trim() &&
      upstream.trim() &&
      validUrl &&
      (!id || model) &&
      (id || key.trim()) &&
      Number.isSafeInteger(Number(context)) &&
      Number(context) > 0 &&
      Number.isSafeInteger(Number(output)) &&
      Number(output) > 0,
  )
  return (
    <ResourceDialog
      title={t(id ? 'settings.models.editTitle' : 'settings.models.addTitle')}
      onClose={onClose}
      valid={valid}
      loading={loading}
      error={error}
      reload={id ? () => setRetry((value) => value + 1) : undefined}
      onSave={() =>
        save(
          {
            display_name: name.trim(),
            model_id: upstream.trim(),
            protocol,
            base_url: url.trim(),
            ...(key ? { api_key: key } : {}),
            advanced_config: { context_window_tokens: Number(context), max_output_tokens: Number(output), supports_vision: vision },
          },
          id ?? undefined,
        )
      }
    >
      <Field>
        <FieldLabel htmlFor="model-name">{t('settings.models.displayName')}</FieldLabel>
        <Input id="model-name" value={name} placeholder={t('settings.models.namePlaceholder')} required onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor="model-protocol">{t('settings.models.type')}</FieldLabel>
        <Select
          items={TYPES}
          value={protocol}
          onValueChange={(v) => {
            if (v) setProtocol(v as ModelType)
          }}
        >
          <SelectTrigger id="model-protocol">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(TYPES).map(([id, label]) => (
              <SelectItem key={id} value={id}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field>
        <FieldLabel htmlFor="model-upstream">{t('settings.models.model')}</FieldLabel>
        <Input id="model-upstream" value={upstream} placeholder={t('settings.models.modelPlaceholder')} required onChange={(e) => setUpstream(e.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor="model-url">{t('settings.models.baseUrl')}</FieldLabel>
        <Input id="model-url" type="url" value={url} placeholder="https://api.example.com/v1" required onChange={(e) => setUrl(e.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor="model-key">{t('settings.models.apiKey')}</FieldLabel>
        <Input
          id="model-key"
          type="password"
          autoComplete="off"
          value={key}
          required={!id}
          placeholder={t(model?.api_key_configured ? 'settings.models.apiKeyKeep' : 'settings.models.apiKeyNew')}
          onChange={(e) => setKey(e.target.value)}
        />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field>
          <FieldLabel htmlFor="model-context">{t('settings.models.contextWindow')}</FieldLabel>
          <Input id="model-context" type="number" min={1} step={1} required value={context} onChange={(e) => setContext(e.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="model-output">{t('settings.models.maxOutput')}</FieldLabel>
          <Input id="model-output" type="number" min={1} step={1} required value={output} onChange={(e) => setOutput(e.target.value)} />
        </Field>
      </div>
      <Field orientation="horizontal">
        <FieldLabel htmlFor="model-vision">{t('settings.models.supportsImages')}</FieldLabel>
        <Switch id="model-vision" checked={vision} onCheckedChange={setVision} />
      </Field>
    </ResourceDialog>
  )
}
