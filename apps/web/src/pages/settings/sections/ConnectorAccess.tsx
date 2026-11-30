/**
 * [INPUT]: 依赖设置仓库的凭证、目录同步、授权和工具接口，以及共享工具目录、搜索框、资源头像与外部浏览器入口。
 * [OUTPUT]: 提供连接器详情、凭证配置与可检索工具目录；凭证读取后立即展示，目录版本或授权信息不一致时才同步，新增或变化的凭证同步后可启用；用途摘要直接展示，完整名称和说明按需展开。授权轮询按请求标识运行，结果按窗口当前语言显示。
 * 撤销确认在详情就绪后显示连接器与凭证名称，提交和回执分别提示撤销进度与结果。
 * [POS]: 连接器分区的访问配置界面；内置知识库读取目录自带工具，不访问普通连接器接口；请求头与 OAuth 共用服务端凭证目录及提交时的字段校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { KNOWLEDGE_BASE_CONNECTOR_ID } from '@monkeyai/protocol'
import type { AgentCredential, ConnectorCredential, CredentialDetail, CredentialPatch, MCPTool } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Field, FieldDescription, FieldGroup } from '@monkeyai/ui/components/field'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@monkeyai/ui/components/input-group'
import { Label } from '@monkeyai/ui/components/label'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon, McpServerIcon, Search01Icon } from '@hugeicons/core-free-icons'
import { useSettings, type ServerConnector } from '@/features/settings/store'
import { useLocalizedConfig } from '@/features/settings/useLocalized'
import { availableCredentials } from '@/features/settings/connector-context'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'
import { host } from '@/services/host'
import { ResourceDialog } from '../ResourceEditor'
import { ResourceForm, ResourceTextField } from '../ResourceForm'
import { HeaderEditor, headerRows } from '../HeaderEditor'
import { ToolCatalogItem } from '@/entities/tool-call/ToolCatalogItem'
import { friendlyError } from '@/shared/errors'
import './connector-access.css'

/** 服务端新增的状态还没有文案时显示原文 */
function credentialStatus(t: ReturnType<typeof useTranslation>['t'], credential: ConnectorCredential) {
  const status = credential.authorization_status === 'authorized' ? credential.connection_status : credential.authorization_status
  return t('settings.credentials.status.' + status, { defaultValue: status })
}

/** 新读取的凭证须与可调用目录一致，不能用旧网关状态启用已变化的凭证。 */
function matchesCredential(catalog: AgentCredential, credential: ConnectorCredential) {
  return catalog.id === credential.id && catalog.revision === credential.revision && catalog.config_revision === credential.config_revision &&
    catalog.authorization_status === credential.authorization_status && (credential.authorization_status !== 'authorized' || Boolean(catalog.mcp_gateway))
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
  const [syncing, setSyncing] = useState(false)
  const [action, setAction] = useState<{ kind: 'edit' | 'oauth' | 'revoke'; id?: string } | null>(null)
  const [testing, setTesting] = useState(false)
  const [enabling, setEnabling] = useState(false), [enableError, setEnableError] = useState<unknown>(null)
  const busy = useRef(false), translate = useRef(t)
  translate.current = t
  const fingerprint = JSON.stringify(current.credentials)
  useEffect(() => {
    if (!independent) return
    let active = true
    setLoading(true); setSyncing(false); setError(null)
    void list(connector.id).then(async values => {
      if (!active) return
      const choices = values.filter(c => c.authorization_status !== 'revoked')
      setCredentials(choices)
      setSelected(previous => choices.some(c => c.id === previous) ? previous : choices.length === 1 ? choices[0].id : '')
      setLoading(false)
      const catalog = current.credentials ?? []
      if (catalog.length !== values.length || values.some(value => !catalog.some(credential => matchesCredential(credential, value)))) {
        setSyncing(true)
        await refresh()
      }
    }).catch(error => { if (active) setError(error) }).finally(() => { if (active) { setLoading(false); setSyncing(false) } })
    return () => { active = false }
  }, [connector.id, independent, fingerprint, list, refresh, retry])
  const chosen = credentials.find(c => c.id === selected)
  const canEnable = !independent || availableCredentials(current).some(credential => (!requireCredential || credential.id === selected) && credentials.some(value => matchesCredential(credential, value)))
  const changed = () => { setAction(null); setRetry(n => n + 1) }
  async function testSelected() {
    if (busy.current) return
    busy.current = true; setTesting(true)
    try { const result = await test(connector.id, independent ? selected : undefined); toast.success(result.tool_count ? translate.current('settings.tools.tested', { count: result.tool_count }) : translate.current('settings.tools.testedEmpty')); setRetry(n => n + 1) }
    catch (error) { toast.error(friendlyError(error, translate.current)) }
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
      <DialogContent className="connector-access-dialog" closeLabel={t('settings.common.close')}>
        <DialogHeader className="connector-access-header">
          <div className="connector-access-heading">
            <span className="connector-access-icon" aria-hidden="true"><ResourceAvatar kind="connector" id={current.id} path={current.icon_path} className="size-full object-contain" fallback={<HugeiconsIcon icon={McpServerIcon} size={24} strokeWidth={1.6} />} /></span>
            <DialogTitle>{current.name}</DialogTitle>
          </div>
          <DialogDescription className="sr-only">{t('settings.tools.catalog.toolsFor', { name: current.name })}</DialogDescription>
        </DialogHeader>
        <div className="connector-access-body">
        {current.description && <p className="connector-access-description">{current.description}</p>}
        {onEnable && <p className="connector-access-description">{t(requireCredential ? 'settings.credentials.enableSelectionHint' : 'settings.credentials.enableHint')}</p>}
        {independent && <div className="space-y-3">
          <div className="flex items-center justify-between"><p className="text-sm font-medium">{t('settings.credentials.title')}</p><Button size="sm" variant={onEnable && !canEnable ? 'default' : 'outline'} disabled={enabling} onClick={() => setAction({ kind: current.authorization_method === 'oauth' ? 'oauth' : 'edit' })}>{t('settings.credentials.add')}</Button></div>
          {(loading || syncing) && <Spinner />}
          {Boolean(error) && <p role="alert" className="text-sm text-destructive">{friendlyError(error, t)} <Button size="xs" variant="link" onClick={() => setRetry(n => n + 1)}>{t('settings.resources.reload')}</Button></p>}
          {!loading && !error && !credentials.length && <p className="text-sm text-muted-foreground">{t('settings.credentials.empty')}</p>}
          <div role="radiogroup" aria-label={t('settings.credentials.select')} className="space-y-1">
            {credentials.map(credential => <button key={credential.id} type="button" role="radio" aria-checked={selected === credential.id} disabled={enabling} onClick={() => setSelected(credential.id)} className={'flex w-full cursor-pointer items-center justify-between gap-3 rounded-md border px-3 py-2 text-start text-sm ' + (selected === credential.id ? 'border-primary-text bg-accent' : 'border-transparent hover:bg-accent/50')}>
              <bdi className="min-w-0 truncate">{credential.name}</bdi><span className="shrink-0 text-xs text-muted-foreground">{credentialStatus(t, credential)}</span>
            </button>)}
          </div>
          {chosen && <div className="flex flex-wrap gap-2">
            <Button size="xs" variant="outline" disabled={enabling} onClick={() => setAction({ kind: 'edit', id: chosen.id })}>{t('settings.common.edit')}</Button>
            {current.authorization_method === 'oauth' && <Button size="xs" variant="outline" disabled={enabling} onClick={() => setAction({ kind: 'oauth', id: chosen.id })}>{t('settings.credentials.reauthorize')}</Button>}
            <Button size="xs" variant="ghost" disabled={enabling} onClick={() => setAction({ kind: 'revoke', id: chosen.id })}>{t('settings.credentials.revoke')}</Button>
          </div>}
        </div>}
        {(!independent || chosen) && <div className="connector-access-tools">
          {chosen?.last_error && <p className="text-xs text-destructive select-text">{chosen.last_error}</p>}
          <ConnectorTools catalog={builtinKnowledge ? current.tools ?? [] : undefined} key={selected} id={connector.id} credentialId={independent ? selected : undefined} revision={`${retry}:${chosen?.revision}:${chosen?.config_revision}:${fingerprint}:${current.tools_version}`}
            label={chosen ? t('settings.credentials.toolsFor', { name: chosen.name }) : t('settings.tools.catalog.title')}
            actions={!builtinKnowledge && current.authorization_mode !== 'centralized' && <Button size="xs" variant="outline" disabled={testing || enabling || independent && chosen?.authorization_status !== 'authorized'} onClick={() => void testSelected()}>{testing && <Spinner />}{t('settings.tools.test')}</Button>} />
        </div>}
        {Boolean(enableError) && <p role="alert" className="text-sm text-destructive">{friendlyError(enableError, t)}</p>}
        </div>
        {onEnable && <DialogFooter className="connector-access-footer">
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

function ConnectorTools({ id, credentialId, revision, catalog, label, actions }: { id: string; credentialId?: string; revision: string; catalog?: MCPTool[]; label: string; actions?: ReactNode }) {
  const { t } = useTranslation()
  const load = useSettings(s => s.getConnectorTools)
  const [query, setQuery] = useState(''), [retry, setRetry] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState<{ key: string; tools?: MCPTool[]; error?: unknown } | null>(null)
  const key = `${id}:${credentialId}:${revision}:${retry}`
  useEffect(() => {
    let active = true
    if (catalog) return
    void load(id, credentialId).then(tools => { if (active) setValue({ key, tools }) }).catch(error => { if (active) setValue({ key, error }) })
    return () => { active = false }
  }, [id, credentialId, key, load, catalog])
  const loading = !catalog && value?.key !== key
  const error = !catalog && !loading && value?.error
  const tools = catalog ?? (!loading && !error ? value?.tools : undefined)
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const filtered = tools?.filter(tool => terms.every(term => `${tool.name} ${tool.description ?? ''}`.toLocaleLowerCase().includes(term)))
  return <section className="connector-tools" aria-label={label}>
    <div className="connector-tools-toolbar">
      <h3>{t('settings.tools.catalog.title')}{tools && <span>{query.trim() ? `${filtered?.length} / ${tools.length}` : tools.length}</span>}</h3>
      {Boolean(tools?.length) && <InputGroup className="connector-tools-search">
        <InputGroupAddon><HugeiconsIcon icon={Search01Icon} size={15} /></InputGroupAddon>
        <InputGroupInput ref={input} aria-label={t('settings.tools.catalog.search')} placeholder={t('settings.tools.catalog.search')} value={query} onChange={event => setQuery(event.target.value)} />
        {query && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" aria-label={t('settings.resources.clearSearch')} onClick={() => { setQuery(''); input.current?.focus() }}><HugeiconsIcon icon={Cancel01Icon} size={13} /></InputGroupButton></InputGroupAddon>}
      </InputGroup>}
      {actions}
    </div>
    {loading ? <div className="connector-tools-empty" role="status"><Spinner /><span className="sr-only">{t('settings.common.loading')}</span></div>
      : error ? <div className="connector-tools-empty" role="alert"><p>{friendlyError(error, t)}</p><Button size="sm" variant="outline" onClick={() => setRetry(value => value + 1)}>{t('settings.resources.reload')}</Button></div>
      : !tools?.length ? <p className="connector-tools-empty">{t('settings.tools.catalog.empty')}</p>
      : !filtered?.length ? <p className="connector-tools-empty" role="status">{t('settings.tools.catalog.noMatches')}</p>
      : <div className="connector-tools-list">{filtered.map(tool => <ToolCatalogItem key={tool.name} name={tool.name} description={tool.description} preview />)}</div>}
  </section>
}

function CredentialEditor({ connector, credentialId, onClose }: { connector: ServerConnector; credentialId?: string; onClose(): void }) {
  const { t } = useTranslation(), state = useCredential(connector.id, credentialId)
  const create = useSettings(s => s.createCredential), update = useSettings(s => s.updateCredential)
  const [name, setName] = useState(''), [replace, setReplace] = useState(false), [headers, setHeaders] = useState(() => headerRows({ Authorization: '' }))
  useEffect(() => { if (state.detail) setName(state.detail.credential.name) }, [state.detail])
  const editHeaders = connector.authorization_method !== 'oauth' && (!credentialId || replace)
  return <ResourceDialog title={t(credentialId ? 'settings.credentials.edit' : 'settings.credentials.add')} description={t('settings.credentials.connectionHint', { name: connector.name })} onClose={onClose} loading={state.loading} error={state.error} reload={state.reload} validateFields valid={!credentialId || Boolean(state.detail)} onSave={() => {
    const input: CredentialPatch = { name }
    if (editHeaders) input.http_headers = Object.fromEntries(headers.map(h => [h.key.trim(), h.value]))
    return credentialId ? update(connector.id, credentialId, input, state.detail!.etag) : create(connector.id, { name, http_headers: input.http_headers! })
  }}>
    <FieldGroup className="gap-5">
      <ResourceTextField label={t('settings.credentials.name')} id="credential-name" dir="auto" className="shadow-none" value={name} maxLength={128}
        onChange={event => setName(event.target.value)} placeholder={t('settings.credentials.namePlaceholder')} />
      {credentialId && connector.authorization_method !== 'oauth' && <Field className="gap-2">
        <div className="flex items-center gap-2">
          <Checkbox id="credential-replace" checked={replace} onCheckedChange={checked => setReplace(Boolean(checked))} />
          <Label htmlFor="credential-replace" className="font-normal">{t('settings.credentials.replace')}</Label>
        </div>
        <FieldDescription className="text-xs">{t('settings.credentials.savedValueHint')}</FieldDescription>
      </Field>}
      {editHeaders && <HeaderEditor credential required idPrefix="credential" rows={headers} onChange={setHeaders} hint={t('settings.credentials.headersHint')} />}
    </FieldGroup>
  </ResourceDialog>
}

function CredentialRevoke({ connector, credentialId, onClose }: { connector: ServerConnector; credentialId: string; onClose(): void }) {
  const { t } = useTranslation(), state = useCredential(connector.id, credentialId)
  const revoke = useSettings(s => s.revokeCredential)
  return <ResourceDialog
    title={t('settings.credentials.revoke')}
    description={state.detail ? t('settings.credentials.revokeHint', { connector: connector.name, name: state.detail.credential.name }) : undefined}
    submitLabel={t('settings.credentials.revoke')}
    busyLabel={t('settings.credentials.revoking')}
    successText={t('settings.credentials.revoked')}
    destructive loading={state.loading} error={state.error} reload={state.reload}
    valid={Boolean(state.detail)} onClose={onClose}
    onSave={() => revoke(connector.id, credentialId, state.detail!.etag)}
  />
}

function CredentialOAuth({ connector, credentialId, onClose }: { connector: ServerConnector; credentialId?: string; onClose(): void }) {
  const { t } = useTranslation(), state = useCredential(connector.id, credentialId)
  const authorize = useSettings(s => s.authorizeConnector), status = useSettings(s => s.getConnectorAuthorization)
  const [name, setName] = useState(''), [authorizationId, setAuthorizationId] = useState(''), [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ key: 'settings.tools.authorizationFailed' | 'settings.tools.authorizationExpired' } | { cause: unknown } | null>(null)
  const active = useRef(true), sending = useRef(false)
  const onAuthorized = useEffectEvent(() => { toast.success(t('settings.tools.authorized')); onClose() })
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  useEffect(() => {
    if (!authorizationId) return
    let live = true, timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const value = await status(authorizationId)
        if (!live) return
        if (value.status === 'succeeded') onAuthorized()
        else if (value.status === 'failed' || value.status === 'expired') {
          setFailure({ key: value.status === 'expired' ? 'settings.tools.authorizationExpired' : 'settings.tools.authorizationFailed' })
          setAuthorizationId('')
        }
        else timer = setTimeout(() => void poll(), 1500)
      } catch (error) { if (live) { setFailure({ cause: error }); setAuthorizationId('') } }
    }
    timer = setTimeout(() => void poll(), 1000)
    return () => { live = false; clearTimeout(timer) }
  }, [authorizationId, status])
  const message = failure && 'key' in failure ? t(failure.key)
    : failure || state.error ? friendlyError(failure ? failure.cause : state.error, t) : ''
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}><DialogContent closeLabel={t('settings.common.close')}>
    <DialogHeader><DialogTitle>{t(credentialId ? 'settings.credentials.reauthorize' : 'settings.credentials.add')}</DialogTitle><DialogDescription>{t('settings.tools.oauthHint')}</DialogDescription></DialogHeader>
    <ResourceForm validateFields className="grid gap-4" onSubmit={event => {
      event.preventDefault()
      event.stopPropagation()
      if (sending.current || busy || authorizationId || (credentialId && !state.detail)) return
      sending.current = true; setBusy(true); setFailure(null)
      void authorize(connector.id, state.detail?.credential.name ?? name, credentialId, state.detail?.etag).then(async result => {
        if (!active.current) return
        await host.openExternal(result.authorization_url)
        if (active.current) setAuthorizationId(result.id)
      }).catch(error => { if (active.current) setFailure({ cause: error }) }).finally(() => { sending.current = false; if (active.current) setBusy(false) })
    }}>
      {state.loading && <Spinner />}
      {!credentialId && <ResourceTextField label={t('settings.credentials.name')} id="credential-name" dir="auto" className="shadow-none" value={name} maxLength={128}
        onChange={event => setName(event.target.value)} placeholder={t('settings.credentials.namePlaceholder')} />}
      {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
      {authorizationId && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />{t('settings.tools.awaitingAuthorization')}</p>}
      <Button type="submit" disabled={busy || Boolean(authorizationId) || Boolean(credentialId && !state.detail)}>{busy && <Spinner />}{t('settings.tools.authorize')}</Button>
    </ResourceForm>
  </DialogContent></Dialog>
}
