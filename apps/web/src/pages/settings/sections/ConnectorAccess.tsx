import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { Delete02Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import type { ConnectorCredential, CredentialDetail, CredentialPatch, MCPTool } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Label } from '@monkeyai/ui/components/label'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useSettings, type ServerConnector } from '@/features/settings/store'
import { host } from '@/services/host'
import { ResourceDialog } from '../ResourceEditor'
import { errorMessage } from '@/shared/errors'

/** 服务端新增的状态还没有文案时显示原文 */
function credentialStatus(t: ReturnType<typeof useTranslation>['t'], credential: ConnectorCredential) {
  const status = credential.authorization_status === 'authorized' ? credential.connection_status : credential.authorization_status
  return t('settings.credentials.status.' + status, { defaultValue: status })
}

function useCredential(id: string, credentialId?: string) {
  const get = useSettings(s => s.getCredential)
  const [detail, setDetail] = useState<CredentialDetail | null>(null), [error, setError] = useState<unknown>(null), [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!credentialId) return
    let active = true
    setDetail(null); setError(null)
    void get(id, credentialId).then(value => { if (active) setDetail(value) }).catch(error => { if (active) setError(error) })
    return () => { active = false }
  }, [id, credentialId, get, retry])
  return { detail, error, loading: Boolean(credentialId && !detail && !error), reload: () => setRetry(n => n + 1) }
}

export function ConnectorToolsDialog({ connector, onClose }: { connector: ServerConnector; onClose(): void }) {
  const { t } = useTranslation()
  const current = useSettings(s => s.config?.server.connectors.find(c => c.id === connector.id)) ?? connector
  const list = useSettings(s => s.listCredentials), test = useSettings(s => s.testConnector)
  const independent = current.authorization_mode === 'independent'
  const [credentials, setCredentials] = useState<ConnectorCredential[]>([]), [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(independent), [error, setError] = useState<unknown>(null), [retry, setRetry] = useState(0)
  const [action, setAction] = useState<{ kind: 'edit' | 'oauth' | 'revoke'; id?: string } | null>(null)
  const [testing, setTesting] = useState(false)
  const busy = useRef(false)
  const fingerprint = JSON.stringify(current.credentials)
  useEffect(() => {
    if (!independent) return
    let active = true
    setLoading(true); setError(null)
    void list(connector.id).then(values => {
      if (!active) return
      const choices = values.filter(c => c.authorization_status !== 'revoked')
      setCredentials(choices)
      setSelected(previous => choices.some(c => c.id === previous) ? previous : choices.length === 1 ? choices[0].id : '')
    }).catch(error => { if (active) setError(error) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [connector.id, independent, fingerprint, list, retry])
  const chosen = credentials.find(c => c.id === selected)
  const changed = () => { setAction(null); setRetry(n => n + 1) }
  async function testSelected() {
    if (busy.current) return
    busy.current = true; setTesting(true)
    try { const result = await test(connector.id, independent ? selected : undefined); toast.success(t('settings.tools.tested', { count: result.tool_count })); setRetry(n => n + 1) }
    catch (error) { toast.error(errorMessage(error)) }
    finally { busy.current = false; setTesting(false) }
  }
  return <>
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader><DialogTitle>{connector.name}</DialogTitle><DialogDescription>{t(independent ? 'settings.credentials.hint' : 'settings.tools.availableTools')}</DialogDescription></DialogHeader>
        {independent && <div className="space-y-3">
          <div className="flex items-center justify-between"><p className="text-sm font-medium">{t('settings.credentials.title')}</p><Button size="sm" variant="outline" onClick={() => setAction({ kind: current.authorization_method === 'oauth' ? 'oauth' : 'edit' })}>{t('settings.credentials.add')}</Button></div>
          {loading && <Spinner />}
          {Boolean(error) && <p role="alert" className="text-sm text-destructive">{errorMessage(error)} <Button size="xs" variant="link" onClick={() => setRetry(n => n + 1)}>{t('settings.resources.reload')}</Button></p>}
          {!loading && !error && !credentials.length && <p className="text-sm text-muted-foreground">{t('settings.credentials.empty')}</p>}
          <div role="radiogroup" aria-label={t('settings.credentials.select')} className="max-h-48 space-y-1 overflow-auto">
            {credentials.map(credential => <button key={credential.id} type="button" role="radio" aria-checked={selected === credential.id} onClick={() => setSelected(credential.id)} className={'flex w-full items-center justify-between gap-3 rounded-md border px-3 py-2 text-left text-sm ' + (selected === credential.id ? 'border-primary bg-accent' : 'border-transparent hover:bg-accent/50')}>
              <span className="min-w-0 truncate">{credential.name}</span><span className="shrink-0 text-xs text-muted-foreground">{credentialStatus(t, credential)}</span>
            </button>)}
          </div>
          {chosen && <div className="flex flex-wrap gap-2">
            <Button size="xs" variant="outline" onClick={() => setAction({ kind: 'edit', id: chosen.id })}>{t('settings.common.edit')}</Button>
            {current.authorization_method === 'oauth' && <Button size="xs" variant="outline" onClick={() => setAction({ kind: 'oauth', id: chosen.id })}>{t('settings.credentials.reauthorize')}</Button>}
            <Button size="xs" variant="ghost" onClick={() => setAction({ kind: 'revoke', id: chosen.id })}>{t('settings.credentials.revoke')}</Button>
          </div>}
        </div>}
        {(!independent || chosen) && <div className="space-y-3 border-t pt-3">
          <div className="flex items-center justify-between gap-2"><p className="text-sm font-medium">{chosen ? t('settings.credentials.toolsFor', { name: chosen.name }) : t('settings.tools.availableTools')}</p>
            {current.authorization_mode !== 'centralized' && <Button size="xs" variant="outline" disabled={testing || independent && chosen?.authorization_status !== 'authorized'} onClick={() => void testSelected()}>{testing && <Spinner />}{t('settings.tools.test')}</Button>}
          </div>
          {chosen?.last_error && <p className="text-xs text-destructive">{chosen.last_error}</p>}
          <ConnectorTools key={selected} id={connector.id} credentialId={independent ? selected : undefined} revision={`${retry}:${chosen?.revision}:${chosen?.config_revision}:${fingerprint}:${current.tools_version}`} />
        </div>}
      </DialogContent>
    </Dialog>
    {action?.kind === 'edit' && <CredentialEditor connector={current} credentialId={action.id} onClose={changed} />}
    {action?.kind === 'oauth' && <CredentialOAuth connector={current} credentialId={action.id} onClose={changed} />}
    {action?.kind === 'revoke' && action.id && <CredentialRevoke connector={current} credentialId={action.id} onClose={changed} />}
  </>
}

function ConnectorTools({ id, credentialId, revision }: { id: string; credentialId?: string; revision: string }) {
  const { t } = useTranslation()
  const load = useSettings(s => s.getConnectorTools)
  const [value, setValue] = useState<{ key: string; tools?: MCPTool[]; error?: unknown } | null>(null)
  const key = `${id}:${credentialId}:${revision}`
  useEffect(() => {
    let active = true
    void load(id, credentialId).then(tools => { if (active) setValue({ key, tools }) }).catch(error => { if (active) setValue({ key, error }) })
    return () => { active = false }
  }, [id, credentialId, key, load])
  if (value?.key !== key) return <Spinner />
  if (value.error) return <p role="alert" className="text-xs text-destructive">{errorMessage(value.error)}</p>
  return <div className="max-h-64 divide-y overflow-auto">
    {value.tools?.map(tool => <div key={tool.name} className="space-y-1 py-2"><p className="text-sm font-medium">{tool.name}</p><p className="text-xs text-muted-foreground">{tool.description}</p></div>)}
    {!value.tools?.length && <p className="text-xs text-muted-foreground">{t('settings.tools.noTools')}</p>}
  </div>
}

function CredentialEditor({ connector, credentialId, onClose }: { connector: ServerConnector; credentialId?: string; onClose(): void }) {
  const { t } = useTranslation(), state = useCredential(connector.id, credentialId)
  const create = useSettings(s => s.createCredential), update = useSettings(s => s.updateCredential)
  const [name, setName] = useState(''), [replace, setReplace] = useState(false), [headers, setHeaders] = useState([{ key: 'Authorization', value: '' }])
  useEffect(() => { if (state.detail) setName(state.detail.credential.name) }, [state.detail])
  const editHeaders = connector.authorization_method !== 'oauth' && (!credentialId || replace)
  const names = headers.map(h => h.key.trim().toLowerCase())
  const valid = Boolean(name.trim()) && (!editHeaders || headers.length > 0 && new Set(names).size === names.length && headers.every(h => h.key.trim() && h.value.trim()))
  return <ResourceDialog title={t(credentialId ? 'settings.credentials.edit' : 'settings.credentials.add')} description={t('settings.credentials.connectionHint', { name: connector.name })} onClose={onClose} loading={state.loading} error={state.error} reload={state.reload} valid={valid && (!credentialId || Boolean(state.detail))} onSave={() => {
    const input: CredentialPatch = { name }
    if (editHeaders) input.http_headers = Object.fromEntries(headers.map(h => [h.key.trim(), h.value]))
    return credentialId ? update(connector.id, credentialId, input, state.detail!.etag) : create(connector.id, { name, http_headers: input.http_headers! })
  }}>
    <FieldGroup className="gap-5">
      <Field className="gap-2">
        <FieldLabel htmlFor="credential-name">{t('settings.credentials.name')}</FieldLabel>
        <Input id="credential-name" className="shadow-none" value={name} maxLength={128} onChange={event => setName(event.target.value)} placeholder={t('settings.credentials.namePlaceholder')} />
      </Field>
      {credentialId && connector.authorization_method !== 'oauth' && <Field className="gap-2">
        <div className="flex items-center gap-2">
          <Checkbox id="credential-replace" checked={replace} onCheckedChange={checked => setReplace(Boolean(checked))} />
          <Label htmlFor="credential-replace" className="font-normal">{t('settings.credentials.replace')}</Label>
        </div>
        <FieldDescription className="text-xs">{t('settings.credentials.savedValueHint')}</FieldDescription>
      </Field>}
      {editHeaders && <section className="space-y-2.5" aria-label={t('settings.tools.headers')}>
        <div className="overflow-hidden rounded-lg border border-border/70">
          <div aria-hidden="true" className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_2rem] gap-2 border-b border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            <span>{t('settings.tools.headerName')}</span><span>{t('settings.tools.headerValue')}</span>
          </div>
          <div className="space-y-2 p-3">
            {headers.map((header, index) => <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_2rem] items-center gap-2">
              <div className="min-w-0">
                <Label className="sr-only" htmlFor={'credential-header-' + index}>{t('settings.tools.headerName')} {index + 1}</Label>
                <Input id={'credential-header-' + index} className="bg-background shadow-none" value={header.key} spellCheck={false} autoCapitalize="none" autoComplete="off" placeholder="X-API-Key" onChange={event => setHeaders(items => items.map((item, i) => i === index ? { ...item, key: event.target.value } : item))} />
              </div>
              <div className="min-w-0">
                <Label className="sr-only" htmlFor={'credential-value-' + index}>{t('settings.tools.headerValue')} {index + 1}</Label>
                <Input id={'credential-value-' + index} className="bg-background shadow-none" type="password" autoComplete="new-password" placeholder={t('settings.credentials.valuePlaceholder')} value={header.value} onChange={event => setHeaders(items => items.map((item, i) => i === index ? { ...item, value: event.target.value } : item))} />
              </div>
              <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive" aria-label={t('settings.credentials.removeHeader', { index: index + 1 })} title={t('settings.common.remove')} onClick={() => setHeaders(items => items.filter((_, i) => i !== index))}>
                <HugeiconsIcon icon={Delete02Icon} size={15} />
              </Button>
            </div>)}
            {!headers.length && <p className="py-2 text-center text-xs text-muted-foreground">{t('settings.credentials.emptyHeaders')}</p>}
          </div>
          <div className="border-t border-border/60 px-2 py-1.5">
            <Button type="button" size="sm" variant="ghost" className="gap-1.5 text-xs font-normal text-muted-foreground hover:text-foreground" onClick={() => setHeaders(items => [...items, { key: '', value: '' }])}>
              <HugeiconsIcon icon={PlusSignIcon} size={14} />{t('settings.tools.addHeader')}
            </Button>
          </div>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">{t('settings.credentials.headersHint')}</p>
      </section>}
    </FieldGroup>
  </ResourceDialog>
}

function CredentialRevoke({ connector, credentialId, onClose }: { connector: ServerConnector; credentialId: string; onClose(): void }) {
  const { t } = useTranslation(), state = useCredential(connector.id, credentialId)
  const revoke = useSettings(s => s.revokeCredential)
  return <ResourceDialog title={t('settings.credentials.revoke')} description={t('settings.credentials.revokeHint', { name: state.detail?.credential.name ?? '' })} submitLabel={t('settings.credentials.revoke')} destructive loading={state.loading} error={state.error} reload={state.reload} valid={Boolean(state.detail)} onClose={onClose} onSave={() => revoke(connector.id, credentialId, state.detail!.etag)} />
}

function CredentialOAuth({ connector, credentialId, onClose }: { connector: ServerConnector; credentialId?: string; onClose(): void }) {
  const { t } = useTranslation(), state = useCredential(connector.id, credentialId)
  const authorize = useSettings(s => s.authorizeConnector), status = useSettings(s => s.getConnectorAuthorization)
  const [name, setName] = useState(''), [authorizationId, setAuthorizationId] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(null)
  const active = useRef(true), sending = useRef(false), close = useRef(onClose)
  close.current = onClose
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  useEffect(() => { if (state.detail) setName(state.detail.credential.name) }, [state.detail])
  useEffect(() => {
    if (!authorizationId) return
    let live = true, timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const value = await status(authorizationId)
        if (!live) return
        if (value.status === 'succeeded') { toast.success(t('settings.tools.authorized')); close.current() }
        else if (value.status === 'failed' || value.status === 'expired') { setError(new Error(t('settings.tools.authorizationFailed'))); setAuthorizationId('') }
        else timer = setTimeout(() => void poll(), 1500)
      } catch (error) { if (live) { setError(error); setAuthorizationId('') } }
    }
    timer = setTimeout(() => void poll(), 1000)
    return () => { live = false; clearTimeout(timer) }
  }, [authorizationId, status, t])
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}><DialogContent>
    <DialogHeader><DialogTitle>{t(credentialId ? 'settings.credentials.reauthorize' : 'settings.credentials.add')}</DialogTitle><DialogDescription>{t('settings.tools.oauthHint')}</DialogDescription></DialogHeader>
    {state.loading && <Spinner />}
    {!credentialId && <Field className="gap-2"><FieldLabel htmlFor="credential-name">{t('settings.credentials.name')}</FieldLabel><Input id="credential-name" className="shadow-none" value={name} maxLength={128} onChange={event => setName(event.target.value)} placeholder={t('settings.credentials.namePlaceholder')} /></Field>}
    {Boolean(error || state.error) && <p role="alert" className="text-sm text-destructive">{errorMessage(error || state.error)}</p>}
    {authorizationId && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />{t('settings.tools.awaitingAuthorization')}</p>}
    <Button disabled={busy || Boolean(authorizationId) || !name.trim() || Boolean(credentialId && !state.detail)} onClick={() => {
      if (sending.current) return
      sending.current = true; setBusy(true); setError(null)
      void authorize(connector.id, name, credentialId, state.detail?.etag).then(async result => {
        if (!active.current) return
        await host.openExternal(result.authorization_url)
        if (active.current) setAuthorizationId(result.id)
      }).catch(error => { if (active.current) setError(error) }).finally(() => { sending.current = false; if (active.current) setBusy(false) })
    }}>{busy && <Spinner />}{t('settings.tools.authorize')}</Button>
  </DialogContent></Dialog>
}
