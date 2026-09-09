import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Delete02Icon, Edit02Icon, PlusSignIcon, RefreshIcon, Share08Icon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Field, FieldGroup, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Switch } from '@monkeyai/ui/components/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@monkeyai/ui/components/table'
import { useSettings, type ModelListing, type ModelType, type UserModel, type UserModelInput } from '@/features/settings/store'
import { useAuth } from '@/features/auth/store'
import { groupResources, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { ResourceGroup } from '../ResourceGroup'
import { SectionHint, SectionLoading, runSave, useSettingsData } from '../shared'
import { ResourceSharingDialog } from './ResourceSharingDialog'

const TYPES: Record<ModelType, string> = { anthropic: 'Anthropic', openai_chat_completions: 'OpenAI Chat', openai_responses: 'OpenAI Responses' }

export function ModelsSection() {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const { config, loading, error } = useSettingsData()
  const { getModel, saveModel, deleteModel, syncNow } = useSettings()
  const [editing, setEditing] = useState<{ model: UserModel | null } | null>(null)
  const [deleting, setDeleting] = useState<ModelListing | null>(null)
  const [sharingId, setSharingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (sharingId && config && !config.models.all.some((model) => model.id === sharingId && model.source === 'mine')) setSharingId(null)
  }, [sharingId, config])
  if (loading && !config) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const { all, status } = config.models
  const run = async (fn: () => Promise<void>, message: string | false = t('settings.common.saved')) => {
    setBusy(true)
    try {
      return await runSave(fn, message || '')
    } finally {
      setBusy(false)
    }
  }
  const groups = groupResources(all, userId)
  const sharingModel = groups.mine.find((model) => model.id === sharingId && model.source === 'mine')

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div className="flex flex-wrap items-center gap-2">
        {status && <Badge variant={status.state === 'error' ? 'destructive' : 'secondary'}>{t(`settings.models.syncState.${status.state}`)}</Badge>}
        <span className="text-xs text-muted-foreground">{status?.fetchedAt ? t('settings.models.syncedAt', { time: new Date(status.fetchedAt).toLocaleString() }) : ''}</span>
        <Button size="sm" variant="ghost" className="ml-auto" disabled={busy || !status} onClick={() => void run(syncNow, t('settings.models.synced'))}>
          <HugeiconsIcon icon={RefreshIcon} size={14} />
          {t('settings.models.syncNow')}
        </Button>
      </div>
      {status?.error && (
        <p role="alert" className="text-xs text-destructive">
          {status.error}
        </p>
      )}
      {!status?.keyPrefix && all.length > 0 && <p className="text-xs text-destructive">{t('settings.models.keyMissingHint')}</p>}
      {RESOURCE_CATEGORIES.map((category) => {
        const models = groups[category]
        return (
          <ResourceGroup
            key={category}
            category={category}
            empty={models.length === 0}
            actions={
              category === 'mine' && (
                <Button size="sm" disabled={busy || !status} onClick={() => setEditing({ model: null })}>
                  <HugeiconsIcon icon={PlusSignIcon} size={14} />
                  {t('settings.models.addTitle')}
                </Button>
              )
            }
          >
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('settings.models.displayName')}</TableHead>
                    <TableHead>{t('settings.models.type')}</TableHead>
                    <TableHead>{t('settings.models.contextWindow')}</TableHead>
                    <TableHead className="w-52" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {models.map((m) => (
                    <TableRow key={m.id}>
                      <TableCell className="font-medium">
                        {m.display_name}
                        <div className="mt-1 text-xs font-normal text-muted-foreground">
                          {m.creator?.name}
                          {m.shared_users && m.shared_users.length > 0 && (
                            <span>
                              {m.creator?.name ? ' · ' : ''}
                              {t('settings.models.sharedWith', { count: m.shared_users.length })}
                            </span>
                          )}
                          {all.filter((other) => other.display_name === m.display_name).length > 1 ? ` · ${m.id.slice(0, 8)}` : ''}
                        </div>
                      </TableCell>
                      <TableCell>{TYPES[m.protocol]}</TableCell>
                      <TableCell>{m.context_window_tokens.toLocaleString()}</TableCell>
                      <TableCell className="text-right">
                        {category === 'mine' && m.source === 'mine' && (
                          <>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              disabled={busy}
                              aria-label={t('settings.resources.sharing.action')}
                              title={t('settings.resources.sharing.action')}
                              onClick={() => setSharingId(m.id)}
                            >
                              <HugeiconsIcon icon={Share08Icon} size={16} />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              disabled={busy}
                              aria-label={t('settings.common.edit')}
                              onClick={() =>
                                void run(async () => {
                                  setEditing({ model: await getModel(m.id) })
                                }, false)
                              }
                            >
                              <HugeiconsIcon icon={Edit02Icon} size={16} />
                            </Button>
                            <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={t('settings.common.remove')} onClick={() => setDeleting(m)}>
                              <HugeiconsIcon icon={Delete02Icon} size={16} />
                            </Button>
                          </>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </ResourceGroup>
        )
      })}
      {sharingModel && (
        <ResourceSharingDialog key={sharingModel.id} resource={{ kind: 'model', id: sharingModel.id, name: sharingModel.display_name }} onClose={() => setSharingId(null)} />
      )}
      {editing && (
        <ModelDialog
          model={editing.model}
          onClose={() => setEditing(null)}
          onSave={async (input) => {
            const ok = await run(() => saveModel(input, editing.model?.id))
            if (ok) setEditing(null)
          }}
        />
      )}
      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setDeleting(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('settings.models.remove')}</DialogTitle>
          </DialogHeader>
          <p className="text-sm">{t('settings.models.deleteConfirm', { name: deleting?.display_name ?? '' })}</p>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setDeleting(null)}>
              {t('settings.common.cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  if (deleting) await deleteModel(deleting.id)
                  setDeleting(null)
                }, t('settings.models.deleted'))
              }
            >
              {t('settings.common.remove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function ModelDialog({ model, onClose, onSave }: { model: UserModel | null; onClose: () => void; onSave: (input: UserModelInput) => Promise<void> }) {
  const { t } = useTranslation()
  const [name, setName] = useState(model?.display_name ?? '')
  const [upstream, setUpstream] = useState(model?.model_id ?? '')
  const [protocol, setProtocol] = useState<ModelType>(model?.protocol ?? 'openai_chat_completions')
  const [url, setUrl] = useState(model?.base_url ?? '')
  const [key, setKey] = useState('')
  const [context, setContext] = useState(model ? String(model.advanced_config.context_window_tokens) : '')
  const [output, setOutput] = useState(model ? String(model.advanced_config.max_output_tokens) : '')
  const [vision, setVision] = useState(model?.advanced_config.supports_vision ?? false)
  const [busy, setBusy] = useState(false)
  let validUrl = false
  try {
    const u = new URL(url)
    validUrl = ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password
  } catch {
    /* 输入未完成 */
  }
  const valid = Boolean(
    name.trim() &&
      upstream.trim() &&
      validUrl &&
      (model || key.trim()) &&
      Number.isSafeInteger(Number(context)) &&
      Number(context) > 0 &&
      Number.isSafeInteger(Number(output)) &&
      Number(output) > 0,
  )
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t(model ? 'settings.models.editTitle' : 'settings.models.addTitle')}</DialogTitle>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (!valid || busy) return
            setBusy(true)
            void onSave({
              display_name: name.trim(),
              model_id: upstream.trim(),
              protocol,
              base_url: url.trim(),
              ...(key ? { api_key: key } : {}),
              advanced_config: { context_window_tokens: Number(context), max_output_tokens: Number(output), supports_vision: vision },
            }).finally(() => setBusy(false))
          }}
        >
          <FieldGroup>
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
                required={!model}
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
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {t('settings.common.cancel')}
            </Button>
            <Button type="submit" disabled={!valid || busy}>
              {t(busy ? 'settings.common.saving' : 'settings.common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
