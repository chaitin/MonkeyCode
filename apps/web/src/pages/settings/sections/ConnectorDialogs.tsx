import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { McpServerIcon } from '@hugeicons/core-free-icons'
import type { UserConnectorProvider, UserConnectorProviderInput } from '@monkeyai/protocol'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { hostErrorMessage, useAuth } from '@/features/auth/store'
import { useSettings } from '@/features/settings/store'
import { ResourceActions, ResourceDeleteDialog, ResourceDialog, useResourceDetail } from '../ResourceEditor'
import { ResourceCreateButton, ResourceList, ResourceRow } from '../ResourceList'
import { SectionLoading } from '../shared'

function useProviders() {
  const load = useSettings((s) => s.listProviders)
  const [items, setItems] = useState<UserConnectorProvider[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState<unknown>(null),
    [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    void load()
      .then((value) => {
        if (active) setItems(value)
      })
      .catch((err) => {
        if (active) setError(err)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [load, retry])
  return { items, setItems, loading, error, reload: () => setRetry((value) => value + 1) }
}

export function ConnectorDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useTranslation()
  const detail = useResourceDetail('connector', id),
    providers = useProviders(),
    save = useSettings((s) => s.saveResource)
  const [name, setName] = useState(''),
    [description, setDescription] = useState(''),
    [providerId, setProviderId] = useState(''),
    [creatingProvider, setCreatingProvider] = useState(false)
  useEffect(() => {
    if (detail.detail) {
      const item = detail.detail.resource
      setName(item.name)
      setDescription(item.description ?? '')
      setProviderId(item.provider_id)
    }
  }, [detail.detail])
  const choices = providers.items.filter((provider) => provider.enabled !== false && ['none', 'independent'].includes(provider.authorization_mode))
  const items = Object.fromEntries(choices.map((provider) => [provider.id, provider.name]))
  return (
    <ResourceDialog
      title={t(id ? 'settings.tools.editTitle' : 'settings.tools.addTitle')}
      onClose={onClose}
      loading={detail.loading || (!id && providers.loading)}
      error={detail.error || (!id && providers.error)}
      reload={() => {
        detail.reload()
        providers.reload()
      }}
      valid={Boolean(name.trim() && providerId) && (!id || Boolean(detail.detail))}
      onSave={() => save('connector', { name, description, ...(!id ? { provider_id: providerId } : {}) }, id ?? undefined, detail.detail?.etag)}
    >
      <Field>
        <FieldLabel htmlFor="connector-name">{t('settings.resources.name')}</FieldLabel>
        <Input id="connector-name" value={name} maxLength={200} required onChange={(event) => setName(event.target.value)} />
      </Field>
      {!id && (
        <Field>
          <FieldLabel htmlFor="connector-provider">{t('settings.tools.provider')}</FieldLabel>
          <Select
            items={items}
            value={providerId || null}
            onValueChange={(value) => {
              if (value) setProviderId(String(value))
            }}
          >
            <SelectTrigger id="connector-provider">
              <SelectValue placeholder={t('settings.tools.selectProvider')} />
            </SelectTrigger>
            <SelectContent>
              {choices.map((provider) => (
                <SelectItem key={provider.id} value={provider.id}>
                  {provider.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button type="button" size="sm" variant="link" className="w-fit px-0" onClick={() => setCreatingProvider(true)}>
            {t('settings.tools.newProvider')}
          </Button>
        </Field>
      )}
      {id && detail.detail && <p className="break-all text-xs text-muted-foreground">{detail.detail.resource.url}</p>}
      <Field>
        <FieldLabel htmlFor="connector-description">{t('settings.resources.description')}</FieldLabel>
        <Textarea id="connector-description" rows={2} value={description} onChange={(event) => setDescription(event.target.value)} />
      </Field>
      {creatingProvider && (
        <ProviderDialog
          id={null}
          onClose={() => setCreatingProvider(false)}
          onSaved={(provider) => {
            providers.setItems((previous) => [...previous, provider])
            setProviderId(provider.id)
          }}
        />
      )}
    </ResourceDialog>
  )
}

export function ProvidersDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const providers = useProviders()
  const [editing, setEditing] = useState<{ id: string | null } | null>(null),
    [deleting, setDeleting] = useState<UserConnectorProvider | null>(null)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogHeader className="px-6 pt-6 pb-4 pr-12">
          <DialogTitle>{t('settings.tools.providers')}</DialogTitle>
        </DialogHeader>
        <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-6 pt-1 pb-6">
          <div className="flex justify-end">
            <ResourceCreateButton label={t('settings.tools.newProvider')} onClick={() => setEditing({ id: null })} />
          </div>
          {providers.loading && <SectionLoading />}
          {Boolean(providers.error) && (
            <div role="alert" className="text-sm text-destructive">
              {hostErrorMessage(providers.error)}
              <Button size="sm" variant="link" onClick={providers.reload}>
                {t('settings.resources.reload')}
              </Button>
            </div>
          )}
          {!providers.loading && !providers.error && !providers.items.length && <p className="text-sm text-muted-foreground">{t('settings.tools.noProviders')}</p>}
          <ResourceList>
            {providers.items.map((provider) => {
              const editable = provider.ownership_type === 'user' && provider.owner_user_id === userId
              return (
                <ResourceRow
                  key={provider.id}
                  icon={McpServerIcon}
                  name={provider.name}
                  description={provider.description || provider.url}
                  badges={
                    <>
                      {provider.ownership_type === 'system' && <Badge variant="outline">{t('settings.resources.categories.team')}</Badge>}
                      {provider.enabled === false && <Badge variant="outline">{t('settings.tools.disabled')}</Badge>}
                    </>
                  }
                  onOpen={editable ? () => setEditing({ id: provider.id }) : undefined}
                  actions={editable && <ResourceActions name={provider.name} onEdit={() => setEditing({ id: provider.id })} onDelete={() => setDeleting(provider)} />}
                />
              )
            })}
          </ResourceList>
        </div>
        {editing && <ProviderDialog key={editing.id ?? 'new'} id={editing.id} onClose={() => setEditing(null)} onSaved={providers.reload} />}
        {deleting && (
          <ResourceDeleteDialog
            key={deleting.id}
            kind="provider"
            item={deleting}
            onClose={() => {
              setDeleting(null)
              providers.reload()
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function ProviderDialog({ id, onClose, onSaved }: { id: string | null; onClose: () => void; onSaved: (provider: UserConnectorProvider) => void }) {
  const { t } = useTranslation()
  const detail = useResourceDetail('provider', id),
    save = useSettings((s) => s.saveResource)
  const [form, setForm] = useState({ name: '', description: '', url: '', auth: 'none', authorizationUrl: '', tokenUrl: '', clientId: '', scopes: '', secret: '' })
  useEffect(() => {
    if (detail.detail) {
      const p = detail.detail.resource
      setForm({
        name: p.name,
        description: p.description ?? '',
        url: p.url,
        auth: p.authorization_mode === 'none' ? 'none' : (p.authorization_method ?? 'http_header'),
        authorizationUrl: p.oauth_config?.authorization_url ?? '',
        tokenUrl: p.oauth_config?.token_url ?? '',
        clientId: p.oauth_config?.client_id ?? '',
        scopes: p.oauth_config?.scopes ?? '',
        secret: '',
      })
    }
  }, [detail.detail])
  const authItems = { none: t('settings.tools.noAuth'), http_header: t('settings.tools.headerAuth'), oauth: 'OAuth' }
  const valid =
    Boolean(form.name.trim()) &&
    /^https?:\/\//.test(form.url.trim()) &&
    (form.auth !== 'oauth' || Boolean(form.clientId.trim() && /^https?:\/\//.test(form.authorizationUrl) && /^https?:\/\//.test(form.tokenUrl))) &&
    (!id || Boolean(detail.detail))
  return (
    <ResourceDialog
      title={t(id ? 'settings.tools.editProvider' : 'settings.tools.newProvider')}
      description={id ? t('settings.tools.providerEditHint') : undefined}
      onClose={onClose}
      loading={detail.loading}
      error={detail.error}
      reload={id ? detail.reload : undefined}
      valid={valid}
      onSave={async () => {
        const input: UserConnectorProviderInput = {
          name: form.name,
          description: form.description,
          url: form.url.trim(),
          authorization_mode: form.auth === 'none' ? 'none' : 'independent',
          authorization_method: form.auth === 'none' ? null : (form.auth as 'http_header' | 'oauth'),
        }
        if (form.auth === 'oauth') {
          input.oauth_config = { authorization_url: form.authorizationUrl.trim(), token_url: form.tokenUrl.trim(), client_id: form.clientId.trim(), scopes: form.scopes.trim() }
          if (form.secret) input.oauth_client_secret = form.secret
        }
        const response = await save('provider', input, id ?? undefined, detail.detail?.etag)
        onSaved(response.resource)
      }}
    >
      <Field>
        <FieldLabel htmlFor="provider-name">{t('settings.resources.name')}</FieldLabel>
        <Input id="provider-name" value={form.name} maxLength={200} required onChange={(event) => setForm({ ...form, name: event.target.value })} />
      </Field>
      <Field>
        <FieldLabel htmlFor="provider-url">{t('settings.tools.url')}</FieldLabel>
        <Input id="provider-url" value={form.url} placeholder="https://mcp.example.com/mcp" required onChange={(event) => setForm({ ...form, url: event.target.value })} />
      </Field>
      <Field>
        <FieldLabel htmlFor="provider-auth">{t('settings.tools.authentication')}</FieldLabel>
        <Select
          items={authItems}
          value={form.auth}
          onValueChange={(value) => {
            if (value) setForm({ ...form, auth: String(value) })
          }}
        >
          <SelectTrigger id="provider-auth">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(authItems).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {form.auth === 'oauth' && (
        <>
          <Field>
            <FieldLabel htmlFor="provider-authorize">{t('settings.tools.authorizationUrl')}</FieldLabel>
            <Input id="provider-authorize" value={form.authorizationUrl} required onChange={(event) => setForm({ ...form, authorizationUrl: event.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor="provider-token">{t('settings.tools.tokenUrl')}</FieldLabel>
            <Input id="provider-token" value={form.tokenUrl} required onChange={(event) => setForm({ ...form, tokenUrl: event.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor="provider-client">Client ID</FieldLabel>
            <Input id="provider-client" value={form.clientId} required onChange={(event) => setForm({ ...form, clientId: event.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor="provider-secret">Client Secret</FieldLabel>
            <Input id="provider-secret" type="password" autoComplete="new-password" value={form.secret} onChange={(event) => setForm({ ...form, secret: event.target.value })} />
            {id && <FieldDescription>{t('settings.models.apiKeyKeep')}</FieldDescription>}
          </Field>
          <Field>
            <FieldLabel htmlFor="provider-scopes">{t('settings.tools.scopes')}</FieldLabel>
            <Input id="provider-scopes" value={form.scopes} onChange={(event) => setForm({ ...form, scopes: event.target.value })} />
          </Field>
        </>
      )}
      <Field>
        <FieldLabel htmlFor="provider-description">{t('settings.resources.description')}</FieldLabel>
        <Textarea id="provider-description" rows={2} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />
      </Field>
    </ResourceDialog>
  )
}
