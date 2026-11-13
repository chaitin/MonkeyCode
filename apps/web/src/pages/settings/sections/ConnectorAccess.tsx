/**
 * [INPUT]: 依赖设置仓库的凭证、目录同步、授权和工具接口，以及宿主的外部浏览器入口。
 * [OUTPUT]: 提供凭证配置、授权与单行工具目录；完整名称和说明按需展开，凭证错误可选择复制。
 * [POS]: 连接器分区的访问配置界面；内置知识库读取目录自带工具，不访问普通连接器接口；请求头与 OAuth 共用服务端凭证目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { KNOWLEDGE_BASE_CONNECTOR_ID } from '@monkeyai/protocol'
import type { ConnectorCredential, CredentialDetail, CredentialPatch, MCPTool } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Label } from '@monkeyai/ui/components/label'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useSettings, type ServerConnector } from '@/features/settings/store'
import { useLocalizedConfig } from '@/features/settings/useLocalized'
import { availableCredentials } from '@/features/settings/connector-context'
import { host } from '@/services/host'
import { ResourceDialog } from '../ResourceEditor'
import { HeaderEditor, headersValid, type HeaderRow } from '../HeaderEditor'
import { ToolCatalogItem } from '@/entities/tool-call/ToolCatalogItem'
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

export function ConnectorToolsDialog({ connector, onClose, onEnable, initialCredentialId = '', requireCredential = false }: {
  connector: ServerConnector
  onClose(): void
  onEnable?: (credentialId?: string) => Promise<void>
  initialCredentialId?: string
  requireCredential?: boolean
}) {
  const { t } = useTranslation()
  const current = useLocalizedConfig()?.server.connectors.find(c => c.id === connector.id) ?? connector
  const list = useSettings(s => s.listCredentials), test = useSettings(s => s.testConnector)
  const refresh = useSettings(s => s.refreshConnectors)
  const independent = current.authorization_mode === 'independent'
  const builtinKnowledge = current.id === KNOWLEDGE_BASE_CONNECTOR_ID
  const [credentials, setCredentials] = useState<ConnectorCredential[]>([]), [selected, setSelected] = useState(initialCredentialId)
  const [loading, setLoading] = useState(independent), [error, setError] = useState<unknown>(null), [retry, setRetry] = useState(0)
  const [action, setAction] = useState<{ kind: 'edit' | 'oauth' | 'revoke'; id?: string } | null>(null)
  const [testing, setTesting] = useState(false)
  const [enabling, setEnabling] = useState(false), [enableError, setEnableError] = useState<unknown>(null)
  const busy = useRef(false)
  const fingerprint = JSON.stringify(current.credentials)
  useEffect(() => {
    if (!independent) return
    let active = true
    setLoading(true); setError(null)
    void list(connector.id).then(async values => {
      if (!active) return
      await refresh()
      if (!active) return
      const choices = values.filter(c => c.authorization_status !== 'revoked')
      setCredentials(choices)
      setSelected(previous => choices.some(c => c.id === previous) ? previous : choices.length === 1 ? choices[0].id : '')
    }).catch(error => { if (active) setError(error) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [connector.id, independent, fingerprint, list, refresh, retry])
  const chosen = credentials.find(c => c.id === selected)
  const canEnable = !independent || availableCredentials(current).some(credential => (!requireCredential || credential.id === selected) && credentials.some(value => value.id === credential.id && value.authorization_status === 'authorized'))
  const changed = () => { setAction(null); setRetry(n => n + 1) }
  async function testSelected() {
    if (busy.current) return
    busy.current = true; setTesting(true)
    try { const result = await test(connector.id, independent ? selected : undefined); toast.success(t('settings.tools.tested', { count: result.tool_count })); setRetry(n => n + 1) }
    catch (error) { toast.error(errorMessage(error)) }
    finally { busy.current = false; setTesting(false) }
  }
  async function enable() {
    if (!onEnable || !canEnable || busy.current) return
    busy.current = true; setEnabling(true); setEnableError(null)
    try { await onEnable(independent ? selected : undefined); onClose() }
    catch (error) { setEnableError(error) }
    finally { busy.current = false; setEnabling(false) }
  }
  return <>
    <Dialog open onOpenChange={(open, event) => { if (!open) { if (enabling) event.cancel(); else onClose() } }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader><DialogTitle>{connector.name}</DialogTitle><DialogDescription>{t(onEnable ? requireCredential ? 'settings.credentials.enableSelectionHint' : 'settings.credentials.enableHint' : independent ? 'settings.credentials.hint' : 'settings.tools.availableTools')}</DialogDescription></DialogHeader>
        {independent && <div className="space-y-3">
          <div className="flex items-center justify-between"><p className="text-sm font-medium">{t('settings.credentials.title')}</p><Button size="sm" variant={onEnable && !canEnable ? 'default' : 'outline'} disabled={enabling} onClick={() => setAction({ kind: current.authorization_method === 'oauth' ? 'oauth' : 'edit' })}>{t('settings.credentials.add')}</Button></div>
          {loading && <Spinner />}
          {Boolean(error) && <p role="alert" className="text-sm text-destructive">{errorMessage(error)} <Button size="xs" variant="link" onClick={() => setRetry(n => n + 1)}>{t('settings.resources.reload')}</Button></p>}
          {!loading && !error && !credentials.length && <p className="text-sm text-muted-foreground">{t('settings.credentials.empty')}</p>}
          <div role="radiogroup" aria-label={t('settings.credentials.select')} className="max-h-48 space-y-1 overflow-auto">
            {credentials.map(credential => <button key={credential.id} type="button" role="radio" aria-checked={selected === credential.id} disabled={enabling} onClick={() => setSelected(credential.id)} className={'flex w-full items-center justify-between gap-3 rounded-md border px-3 py-2 text-left text-sm ' + (selected === credential.id ? 'border-primary-text bg-accent' : 'border-transparent hover:bg-accent/50')}>
              <span className="min-w-0 truncate">{credential.name}</span><span className="shrink-0 text-xs text-muted-foreground">{credentialStatus(t, credential)}</span>
            </button>)}
          </div>
          {chosen && <div className="flex flex-wrap gap-2">
            <Button size="xs" variant="outline" disabled={enabling} onClick={() => setAction({ kind: 'edit', id: chosen.id })}>{t('settings.common.edit')}</Button>
            {current.authorization_method === 'oauth' && <Button size="xs" variant="outline" disabled={enabling} onClick={() => setAction({ kind: 'oauth', id: chosen.id })}>{t('settings.credentials.reauthorize')}</Button>}
            <Button size="xs" variant="ghost" disabled={enabling} onClick={() => setAction({ kind: 'revoke', id: chosen.id })}>{t('settings.credentials.revoke')}</Button>
          </div>}
        </div>}
        {(!independent || chosen) && <div className="space-y-3 border-t pt-3">
          <div className="flex items-center justify-between gap-2"><p className="text-sm font-medium">{chosen ? t('settings.credentials.toolsFor', { name: chosen.name }) : t('settings.tools.availableTools')}</p>
            {!builtinKnowledge && current.authorization_mode !== 'centralized' && <Button size="xs" variant="outline" disabled={testing || enabling || independent && chosen?.authorization_status !== 'authorized'} onClick={() => void testSelected()}>{testing && <Spinner />}{t('settings.tools.test')}</Button>}
          </div>
          {chosen?.last_error && <p className="text-xs text-destructive select-text">{chosen.last_error}</p>}
          <ConnectorTools catalog={builtinKnowledge ? current.tools ?? [] : undefined} key={selected} id={connector.id} credentialId={independent ? selected : undefined} revision={`${retry}:${chosen?.revision}:${chosen?.config_revision}:${fingerprint}:${current.tools_version}`} />
        </div>}
        {Boolean(enableError) && <p role="alert" className="text-sm text-destructive">{errorMessage(enableError)}</p>}
        {onEnable && <DialogFooter>
          <Button variant="outline" disabled={enabling} onClick={onClose}>{t('settings.common.cancel')}</Button>
          <Button disabled={!canEnable || loading || Boolean(error) || testing || enabling} onClick={() => void enable()}>{enabling && <Spinner />}{t('settings.credentials.enable')}</Button>
        </DialogFooter>}
      </DialogContent>
    </Dialog>
    {action?.kind === 'edit' && <CredentialEditor connector={current} credentialId={action.id} onClose={changed} />}
    {action?.kind === 'oauth' && <CredentialOAuth connector={current} credentialId={action.id} onClose={changed} />}
    {action?.kind === 'revoke' && action.id && <CredentialRevoke connector={current} credentialId={action.id} onClose={changed} />}
  </>
}

function ConnectorTools({ id, credentialId, revision, catalog }: { id: string; credentialId?: string; revision: string; catalog?: MCPTool[] }) {
  const { t } = useTranslation()
  const load = useSettings(s => s.getConnectorTools)
  const [value, setValue] = useState<{ key: string; tools?: MCPTool[]; error?: unknown } | null>(null)
  const key = `${id}:${credentialId}:${revision}`
  useEffect(() => {
    let active = true
    if (catalog) return
    void load(id, credentialId).then(tools => { if (active) setValue({ key, tools }) }).catch(error => { if (active) setValue({ key, error }) })
    return () => { active = false }
  }, [id, credentialId, key, load, catalog])
  if (!catalog && value?.key !== key) return <Spinner />
  if (!catalog && value?.error) return <p role="alert" className="text-xs text-destructive">{errorMessage(value.error)}</p>
  return <div className="max-h-64 divide-y overflow-auto">
    {(catalog ?? value?.tools)?.map(tool => <ToolCatalogItem key={tool.name} name={tool.name} description={tool.description} />)}
    {!(catalog ?? value?.tools)?.length && <p className="text-xs text-muted-foreground">{t('settings.tools.noTools')}</p>}
  </div>
}

function CredentialEditor({ connector, credentialId, onClose }: { connector: ServerConnector; credentialId?: string; onClose(): void }) {
  const { t } = useTranslation(), state = useCredential(connector.id, credentialId)
  const create = useSettings(s => s.createCredential), update = useSettings(s => s.updateCredential)
  const [name, setName] = useState(''), [replace, setReplace] = useState(false), [headers, setHeaders] = useState<HeaderRow[]>([{ key: 'Authorization', value: '' }])
  useEffect(() => { if (state.detail) setName(state.detail.credential.name) }, [state.detail])
  const editHeaders = connector.authorization_method !== 'oauth' && (!credentialId || replace)
  const valid = Boolean(name.trim()) && (!editHeaders || headers.length > 0 && headersValid(headers))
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
      {editHeaders && <HeaderEditor idPrefix="credential" rows={headers} onChange={setHeaders} hint={t('settings.credentials.headersHint')} />}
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
