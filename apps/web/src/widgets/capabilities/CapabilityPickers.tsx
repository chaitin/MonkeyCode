/**
 * [INPUT]: 依赖能力选择投影、按需读取的连接器工具目录、当前对话的写入回调、凭证配置入口、共用搜索框与固定配色专家默认头像。
 * [OUTPUT]: 导出规则、技能、连接器和专家选择面板；专家项固定名称与单行简介，省略来源与技能清单；技能显示成「显示名 /命令名」，未协商通过的远程设计专家保留可见并置灰；通用助理和设计专家固定在专家列表上方，不随选中重排，并使用内置头像，设计专家与侧栏、输入框共用小图，用户上传的头像和设计小图一样在 24px 底块里留 2px，看起来与内置头像、默认头像一样大，无头像专家使用固定配色默认头像，连接器保留首字占位，检索覆盖所有语言；连接器开启前检查凭证选择，有凭证可选却没定的在详情里列出来就地选。
 * [POS]: composer 能力菜单的交互视图；每次打开固定排序依据，状态实时更新，重开才重排；内置专家不参与这次重排；详情返回沿用本次顺序；派生专家保留原文与多语言检索来源。内置连接器共用本地化名称，没有可用凭证时才交回协调器打开配置。
 * 配置锁定时保留各类选择和可搜索列表，禁用切换、使用技能及管理操作。专家搜索保留未过滤列表的高度，不随结果移动输入框。
 * 连接器和凭据的自定义名称按自身书写方向显示。
 * 设备定时连接器复用任务页译名；浏览器下载操作使用本地化名称，搜索保留原名。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useDesignAvailable, useDesignUnavailableKey } from '@/services/design/availability'
import { compareSkillNames, SKILL_BATCH_SIZE } from '@/features/settings/skill-library'
import { compareResourceNames } from '@/features/settings/resources'
import { inheritLocalization, resourceSearchText } from '@/features/settings/localized'
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon, ArrowRight01Icon } from '@hugeicons/core-free-icons'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@monkeyai/ui/components/dropdown-menu'
import { host } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import type { ExpertSummary, LocalizedText, ResourceOwnership, ResourcePreferenceChange } from '@monkeyai/protocol'
import { ResourceSwitch } from '@/features/settings/ResourceToggle'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'
import { ExpertAvatarFallback } from '@/features/settings/ExpertAvatarFallback'
import { windowTarget } from '@/services/host'
import { SkillName } from '@/shared/ui/SkillName'
import { PickerSearchInput } from '@/shared/ui/PickerSearchInput'
import { describeTool } from '@/entities/tool-call/presentation'
import type { CapabilityChoice, ToolConnection } from './capability-choices'
import { useConnectorToolCatalogs } from './useConnectorToolCatalogs'

export type CapabilitySection = 'rules' | 'skills' | 'tools' | 'experts' | 'knowledgeBases'
interface PanelProps {
  disabled?: boolean
  draft?: boolean
  loading?: boolean
  onManage(section: CapabilitySection): void
}
interface ChoiceProps extends PanelProps {
  onChange(change: ResourcePreferenceChange): Promise<void>
}

function Panel({ section, onManage, disabled, children, actions, manageLabel }: Pick<PanelProps, 'onManage' | 'disabled'> & { section: CapabilitySection; children: ReactNode; actions?: ReactNode; manageLabel?: string }) {
  const { t } = useTranslation()
  return <div className="capability-panel">
    {children}
    <div className="capability-panel-footer">
      {actions}
      <DropdownMenuItem disabled={disabled} onClick={() => onManage(section)}>{manageLabel ?? t('capabilities.' + section + '.manage')}</DropdownMenuItem>
    </div>
  </div>
}

function Search({ section, query, onChange, label }: { section: CapabilitySection; query: string; onChange(value: string): void; label?: string }) {
  const { t } = useTranslation()
  return <PickerSearchInput value={query} onChange={event => { onChange(event.target.value); const list = event.currentTarget.closest('[role="menu"]')?.querySelector('.capability-list'); if (list) list.scrollTop = 0 }} placeholder={label ?? t('capabilities.' + section + '.search')} aria-label={label ?? t('capabilities.' + section + '.search')} onKeyDown={event => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      const menu = event.currentTarget.closest('[role="menu"]')
      const list = menu?.querySelector('.capability-list')
      const next = list?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])')
        ?? menu?.querySelector<HTMLElement>('.capability-panel-footer [role="menuitem"]:not([aria-disabled="true"])')
        ?? list?.querySelector<HTMLElement>('[role^="menuitem"]')
      next?.focus()
    }
    if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation()
  }} />
}

function Issue({ value }: { value?: string }) {
  const { t } = useTranslation()
  return value ? <span className="capability-issue">{t('capabilities.issues.' + value)}</span> : null
}

function OriginLabel({ resource }: { resource: ResourceOwnership }) {
  const { t } = useTranslation()
  if (resource.origin === 'local') return <span className="capability-description">{t('settings.liveResources.local')}</span>
  if (resource.scope === 'shared' && resource.user?.name) return <span className="capability-description">{t('capabilities.owner', { name: resource.user.name })}</span>
  return null
}

function Choice({ item, disabled, onChange }: { item: CapabilityChoice; disabled?: boolean; onChange: ChoiceProps['onChange'] }) {
  const [pending, setPending] = useState(false)
  const sending = useRef(false)
  return <DropdownMenuCheckboxItem className="capability-choice" title={item.description || item.name} label={item.name}
    checked={item.selected} aria-busy={pending || undefined} disabled={disabled || item.locked || !item.change} closeOnClick={false} onCheckedChange={(enabled, event) => {
      if (!item.change || sending.current) { event.cancel(); return }
      sending.current = true
      setPending(true)
      const change = { ...item.change, enabled }
      void Promise.resolve().then(() => onChange(change)).catch(error => notifyError(error)).finally(() => { sending.current = false; setPending(false) })
    }}>
    <span className="capability-initial" aria-hidden="true">{pending ? <Spinner className="size-3.5" /> : item.name.slice(0, 1).toLocaleUpperCase()}</span>
    <span className="min-w-0 flex-1">
      <span className="capability-name">{item.command ? <SkillName command={item.command} name={item.name} primary="name" /> : item.name}</span>
      {item.description && <span className="capability-description">{item.description}</span>}
      <OriginLabel resource={item} />
      <Issue value={item.issue} />
    </span>
  </DropdownMenuCheckboxItem>
}

/** 专家复用固定配色头像，连接器保留首字占位；有图时显示资源图片。 */
function Initial({ name, image }: { name: string; image?: { kind: 'expert' | 'connector'; id: string; path?: string } }) {
  const fallback = image?.kind === 'expert'
    ? <ExpertAvatarFallback id={image.id} className="capability-initial" />
    : <span className="capability-initial" aria-hidden="true">{name.slice(0, 1).toLocaleUpperCase()}</span>
  const design = image?.kind === 'expert' && image.id === 'monkeyai-design'
  // 用户上传的专家头像通常铺满整张图，和设计小图一样在 24px 底块里留 2px，看起来与内置头像、默认头像一样大。
  const uploaded = image?.kind === 'expert' && image.id !== '' && !design
  return image ? <ResourceAvatar {...image} variant="compact" className={`capability-initial capability-avatar${design ? ' capability-avatar-design' : uploaded ? ' capability-avatar-inset' : ''}`} fallback={fallback} /> : fallback
}

const matches = (item: Pick<CapabilityChoice, 'name' | 'description' | 'search'> & LocalizedText, query: string) => (item.search ?? resourceSearchText(item)).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
const selectedFirst = (a: { id: string; name: string; selected: boolean }, b: { id: string; name: string; selected: boolean }) => Number(b.selected) - Number(a.selected) || compareResourceNames(a, b)

/** 面板随菜单关闭卸载；只保留排序依据，不冻结条目的开关、权限或错误状态。 */
function useMenuOrder<T extends { id: string }>(items: T[], compare: (a: T, b: T) => number) {
  const [snapshot, setSnapshot] = useState(items)
  const initial = new Map(snapshot.map(item => [item.id, item]))
  const added = items.filter(item => !initial.has(item.id))
  if (added.length) {
    setSnapshot([...snapshot, ...added])
    for (const item of added) initial.set(item.id, item)
  }
  return { ordered: [...items].sort((a, b) => compare(initial.get(a.id)!, initial.get(b.id)!)), initial }
}

export function RulesPanel({ items, ...props }: ChoiceProps & { items: CapabilityChoice[] }) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const { ordered } = useMenuOrder(items, (a, b) => Number(Boolean(b.locked)) - Number(Boolean(a.locked)) || selectedFirst(a, b))
  const visible = ordered.filter(item => matches(item, query))
  const row = (item: CapabilityChoice) => item.locked
    ? <div key={item.id} className={props.disabled ? 'capability-included opacity-50' : 'capability-included'} title={item.description}>
        <span className="capability-initial" aria-hidden="true">{item.name.slice(0, 1).toLocaleUpperCase()}</span>
        <span className="min-w-0 flex-1"><span className="capability-name">{item.name}</span><span className="capability-description">{item.description}</span><Issue value={item.issue} /></span>
        <span className="capability-count">{t('capabilities.rules.required')}</span>
      </div>
    : <Choice key={item.id} item={item} disabled={props.disabled || props.loading} onChange={props.onChange} />
  return <Panel section="rules" disabled={props.disabled} onManage={props.onManage}>
    <Search section="rules" query={query} onChange={setQuery} />
    <div className="capability-list">
      {visible.map(row)}
      {!visible.length && !props.loading && <p className="capability-empty">{t(query ? 'capabilities.noMatches' : 'capabilities.rules.empty')}</p>}
    </div>
  </Panel>
}

export function SkillsPanel({ items, onUseSkill, ...props }: ChoiceProps & { items: CapabilityChoice[]; onUseSkill?(): void }) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(SKILL_BATCH_SIZE)
  const listRef = useRef<HTMLDivElement>(null)
  const { ordered, initial } = useMenuOrder(items, (a, b) => Number(b.selected) - Number(a.selected) || compareSkillNames(a, b))
  const filtered = ordered.filter(i => matches(i, query))
  const visible = filtered.slice(0, limit)
  const selectedCount = visible.filter(i => initial.get(i.id)?.selected).length
  return <Panel section="skills" disabled={props.disabled} onManage={props.onManage} actions={onUseSkill && <DropdownMenuItem disabled={props.disabled} onClick={onUseSkill} className="capability-use-skill"><span>{t('capabilities.skills.use')}</span><span className="capability-count">/</span></DropdownMenuItem>}>
    <Search section="skills" query={query} onChange={value => { setQuery(value); setLimit(SKILL_BATCH_SIZE); if (listRef.current) listRef.current.scrollTop = 0 }} />
    <div ref={listRef} data-composer-skills-scroll className="capability-list" onScroll={event => {
      const node = event.currentTarget
      if (node.scrollHeight - node.scrollTop - node.clientHeight <= 48 && limit < filtered.length) setLimit(Math.min(filtered.length, limit + SKILL_BATCH_SIZE))
    }}>
      {visible.map((item, index) => <Fragment key={item.id}>
        {index === 0 && initial.get(item.id)?.selected && <p className="capability-section-label">{t('capabilities.skills.selected')}</p>}
        {!initial.get(item.id)?.selected && index === selectedCount && selectedCount > 0 && <p className="capability-section-label">{t('capabilities.skills.additional')}</p>}
        <Choice item={item} disabled={props.loading || props.disabled} onChange={props.onChange} />
      </Fragment>)}
      {!visible.length && !props.loading && <p className="capability-empty">{t(query ? 'capabilities.noMatches' : 'capabilities.skills.empty')}</p>}
    </div>
  </Panel>
}

type ConnectorView = { kind: 'builtin' } | { kind: 'connection'; id: string }

export function ToolsPanel({ builtin, connections, onConfigureConnection, ...props }: ChoiceProps & {
  builtin: CapabilityChoice[]
  connections: ToolConnection[]
  onConfigureConnection(connection: ToolConnection): Promise<void>
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [toolQuery, setToolQuery] = useState('')
  const [view, setView] = useState<ConnectorView | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const backRef = useRef<HTMLDivElement>(null)
  const restore = useRef<ConnectorView | null>(null)
  const translateBuiltin = (item: CapabilityChoice) => {
    const action = describeTool({ name: item.name, title: item.name }).action
    return action === 'other' ? item : { ...item, name: t('tools.actions.' + action), description: item.name }
  }
  const { ordered: builtinTools } = useMenuOrder(builtin.map(translateBuiltin), selectedFirst)
  const visibleBuiltin = builtinTools.filter(item => matches(item, query))
  const searching = !view && Boolean(query.trim())
  const catalogs = useConnectorToolCatalogs(connections, view?.kind === 'connection' ? view.id : undefined, searching)
  const namedConnections = catalogs.rows.map(connection => {
    if (!connection.builtin) return connection
    const name = connection.builtin === 'schedules' ? t('schedule.title') : t('capabilities.tools.builtinConnections.' + connection.builtin)
    const description = connection.builtin === 'browser' ? t(host.platform === 'ohos' ? 'browserControl.hintOhos' : 'browserControl.hint') : connection.description
    const tools = connection.builtin !== 'browser' ? connection.tools : connection.tools.map(tool => {
      if (tool.name !== 'browser_download' && tool.name !== 'browser_downloads') return tool
      const label = t('capabilities.tools.browserOperations.' + tool.name)
      return { ...tool, name: label, search: [label, tool.name, tool.description, tool.search].filter(Boolean).join(' ') }
    })
    return { ...connection, tools, name, description, search: [name, connection.name, description, connection.search].filter(Boolean).join(' ') }
  })
  const { ordered: orderedConnections } = useMenuOrder(namedConnections, selectedFirst)
  const { ordered: connectionTools } = useMenuOrder(namedConnections.flatMap(connection => connection.tools), selectedFirst)
  const visibleConnections = orderedConnections.filter(connection => matches(connection, query) || connection.tools.some(tool => matches(tool, query)) || searching && connection.catalogError)
  const searchingCatalogs = searching && namedConnections.some(connection => connection.catalogStatus === 'loading')
  function connectionSummary(item: typeof namedConnections[number]) {
    if (item.issue) return t('capabilities.issues.' + item.issue)
    if (item.catalogError) return item.catalogError
    if (item.catalogStatus === 'loading') return t('session.loading')
    if (item.catalogStatus === 'unloaded') return t('settings.tools.availableTools')
    return item.tools.length ? t('capabilities.tools.toolCount', { count: item.tools.length }) : t('capabilities.tools.noAvailableTools')
  }
  const connection = view?.kind === 'connection' ? namedConnections.find(item => item.id === view.id) : undefined
  const credential = connection?.credential
  const needsAuth = connection?.issue === 'authorizationRequired' || Boolean(credential && !credential.choices.length)
  const needsCredential = Boolean(credential && credential.choices.length && !credential.choices.some(item => item.id === credential.selectedId))
  const toolIds = new Set(connection?.tools.map(tool => tool.id))
  const tools = (view?.kind === 'builtin' ? builtinTools : connectionTools.filter(tool => toolIds.has(tool.id))).filter(item => matches(item, toolQuery))
  const activeKey = view?.kind === 'connection' ? view.id : view?.kind
  useEffect(() => {
    let active = true
    // Let the menu finish registering its replacement items before restoring focus.
    const frame = requestAnimationFrame(() => {
      if (!active) return
      if (view) backRef.current?.focus()
      else if (restore.current) {
        const previous = restore.current
        const target = previous.kind === 'builtin' ? listRef.current?.querySelector<HTMLElement>('[data-connector-builtin]')
          : [...listRef.current?.querySelectorAll<HTMLElement>('[data-connector-id]') ?? []].find(item => item.dataset.connectorId === previous.id)
        target?.focus()
        restore.current = null
      }
    })
    return () => { active = false; cancelAnimationFrame(frame) }
  }, [activeKey])
  useEffect(() => { if (view?.kind === 'connection' && !connection) setView(null) }, [activeKey, Boolean(connection)])
  const open = (next: ConnectorView, search: string) => { restore.current = next; setToolQuery(search); setView(next) }
  const unresolved = (item: ToolConnection) => Boolean(item.credential && !item.credential.choices.some(credential => credential.id === item.credential!.selectedId))
  const saveConnection = (item: ToolConnection, enabled: boolean) => {
    if (enabled && item.credential?.choices.length && unresolved(item)) {
      // 有凭证可选只是还没定：进详情就地选，选中即启用；不弹设置页
      if (!(view?.kind === 'connection' && view.id === item.id)) open({ kind: 'connection', id: item.id }, '')
      return Promise.resolve()
    }
    if (enabled && (item.issue === 'authorizationRequired' || unresolved(item))) return onConfigureConnection(item)
    return props.onChange({ ...item.change!, enabled })
  }

  if (view && (view.kind === 'builtin' || connection)) return <Panel section="tools" disabled={props.disabled} onManage={props.onManage} manageLabel={needsAuth ? t('capabilities.tools.openSettings') : undefined}>
    <div className="capability-detail-header">
      <DropdownMenuItem ref={backRef} closeOnClick={false} className="capability-detail-back" aria-label={t('capabilities.tools.back')} onClick={() => setView(null)} onKeyDown={event => {
        if (event.key !== 'ArrowDown') return
        const target = listRef.current?.querySelector<HTMLElement>('[role="combobox"]:not([aria-disabled="true"]):not(:disabled), input, [role="menuitemcheckbox"]:not([aria-disabled="true"])')
        if (target) { event.preventDefault(); event.stopPropagation(); target.focus() }
      }}>
        <HugeiconsIcon icon={ArrowLeft01Icon} size={16} />
      </DropdownMenuItem>
      <span className="capability-name min-w-0 flex-1" dir="auto">{view.kind === 'builtin' ? t('capabilities.tools.builtin') : connection!.name}</span>
      {connection && <ResourceSwitch name={connection.name} checked={connection.selected} disabled={connection.locked || props.loading || props.disabled} save={enabled => saveConnection(connection, enabled)} />}
    </div>
    <div ref={listRef} data-composer-connector-detail={needsAuth ? undefined : true} className="capability-list">
      {needsAuth ? <div className="space-y-2 p-3">
        <p className="text-xs text-muted-foreground">{t('capabilities.tools.needsAuthorization')}</p>
        {credential && connection && <DropdownMenuItem closeOnClick={false} disabled={props.loading || props.disabled} onClick={() => void onConfigureConnection(connection).catch(notifyError)}>
          {t('capabilities.tools.configureCredential')}
        </DropdownMenuItem>}
      </div> : <>
        {needsCredential ? <CredentialPicker value={credential!} disabled={props.disabled || props.loading} onChange={async change => { await props.onChange(change); setToolQuery('') }} /> : <>
          {credential && credential.choices.length > 1 && <CredentialChoices value={credential} disabled={props.disabled || props.loading} onChange={async change => { await props.onChange(change); setToolQuery('') }} />}
          {connection?.issue && <Issue value={connection.issue} />}
          <div className="capability-tools-heading">{t('capabilities.tools.availableTools')}</div>
          <Search section="tools" query={toolQuery} onChange={setToolQuery} label={t('capabilities.tools.searchOperations')} />
          <div className="mt-2">
            {tools.map(item => <Choice key={item.id} item={item} disabled={Boolean(connection && !connection.selected) || props.loading || props.disabled} onChange={props.onChange} />)}
            {connection?.catalogStatus === 'loading' ? <p role="status" className="capability-empty">{t('session.loading')}</p>
              : connection?.catalogError && connection.lookup ? <div role="alert" className="capability-empty">
                <p>{connection.catalogError}</p>
                <DropdownMenuItem closeOnClick={false} onClick={() => catalogs.retry(connection.lookup!.key)}>{t('session.retry')}</DropdownMenuItem>
              </div> : !tools.length && <p className="capability-empty">{t(toolQuery ? 'capabilities.noMatches' : 'capabilities.tools.noAvailableTools')}</p>}
          </div>
        </>}
      </>}
    </div>
  </Panel>

  const groupClass = props.disabled ? 'capability-group-trigger opacity-50' : 'capability-group-trigger'
  return <Panel section="tools" disabled={props.disabled} onManage={props.onManage}>
    <Search section="tools" query={query} onChange={setQuery} />
    <div ref={listRef} className="capability-list">
      {visibleBuiltin.length > 0 && <DropdownMenuItem data-connector-builtin closeOnClick={false} className={groupClass} onClick={() => open({ kind: 'builtin' }, query)}>
        <span className="min-w-0 flex-1"><span className="capability-name">{t('capabilities.tools.builtin')}</span><span className="capability-description">{t('capabilities.tools.toolCount', { count: builtin.length })}</span></span>
        <HugeiconsIcon icon={ArrowRight01Icon} className="size-3 text-muted-foreground" />
      </DropdownMenuItem>}
      {visibleConnections.map(item => <div key={item.id} className="capability-connection">
        <DropdownMenuItem data-connector-id={item.id} closeOnClick={false} className={groupClass} onClick={() => open({ kind: 'connection', id: item.id }, matches(item, query) ? '' : query)}>
          <Initial name={item.name} image={item.icon && { kind: 'connector', ...item.icon }} />
          <span className="min-w-0 flex-1"><span className="capability-name" dir="auto">{item.name}</span>
            <span className="capability-description">{connectionSummary(item)}</span>
          </span>
          <HugeiconsIcon icon={ArrowRight01Icon} className="size-3 text-muted-foreground" />
        </DropdownMenuItem>
        <ResourceSwitch name={item.name} checked={item.selected} disabled={item.locked || props.loading || props.disabled} save={enabled => saveConnection(item, enabled)} />
      </div>)}
      {searchingCatalogs ? <p role="status" className="capability-empty">{t('session.loading')}</p>
        : !visibleBuiltin.length && !visibleConnections.length && !props.loading && <p className="capability-empty">{t(query ? 'capabilities.noMatches' : 'capabilities.tools.empty')}</p>}
    </div>
  </Panel>
}

/** 凭证还没定时的详情正文：把每份凭证列成单选项，选中即为本次对话绑定并启用；小下拉加空白看不出要在哪选。 */
function CredentialPicker({ value, disabled, onChange }: { value: NonNullable<ToolConnection['credential']>; disabled?: boolean; onChange: ChoiceProps['onChange'] }) {
  const { t } = useTranslation()
  const [pending, setPending] = useState<string | null>(null)
  return <>
    <p className="capability-credential-hint">{t('capabilities.tools.chooseCredentialHint', { count: value.choices.length })}</p>
    <DropdownMenuRadioGroup value={value.choices.some(item => item.id === value.selectedId) ? value.selectedId : ''} aria-label={t('settings.credentials.select')} onValueChange={id => {
      const credentialId = String(id)
      if (!credentialId || pending) return
      setPending(credentialId)
      void Promise.resolve().then(() => onChange({ kind: 'connector_credential', connectorId: value.connectorId, credentialId })).catch(notifyError).finally(() => setPending(null))
    }}>
      {value.choices.map(item => <DropdownMenuRadioItem key={item.id} value={item.id} disabled={disabled || Boolean(pending)} closeOnClick={false} label={item.name} className="capability-choice">
        <span className="capability-initial" aria-hidden="true">{pending === item.id ? <Spinner className="size-3.5" /> : item.name.slice(0, 1).toLocaleUpperCase()}</span>
        <span className="min-w-0 flex-1"><span className="capability-name" dir="auto">{item.name}</span></span>
      </DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup>
  </>
}

function CredentialChoices({ value, disabled, onChange }: { value: NonNullable<ToolConnection['credential']>; disabled?: boolean; onChange: ChoiceProps['onChange'] }) {
  const { t } = useTranslation()
  const id = useId()
  const [pending, setPending] = useState(false)
  return <Field className="capability-credential gap-2">
    <FieldLabel htmlFor={id} className="text-xs font-normal text-muted-foreground">{t('settings.credentials.select')}</FieldLabel>
    <Select items={Object.fromEntries(value.choices.map(item => [item.id, item.name]))} value={value.choices.some(item => item.id === value.selectedId) ? value.selectedId : null} disabled={disabled || pending} onValueChange={credentialId => {
      if (!credentialId || credentialId === value.selectedId) return
      setPending(true)
      void Promise.resolve().then(() => onChange({ kind: 'connector_credential', connectorId: value.connectorId, credentialId: String(credentialId) })).catch(notifyError).finally(() => setPending(false))
    }}>
      <SelectTrigger id={id} size="sm" className="w-full text-xs"><SelectValue dir="auto" placeholder={t('capabilities.tools.chooseCredential')} /></SelectTrigger>
      <SelectContent align="start" alignItemWithTrigger={false}>
        {value.choices.map(item => <SelectItem key={item.id} value={item.id} className="text-xs"><bdi>{item.name}</bdi></SelectItem>)}
      </SelectContent>
    </Select>
  </Field>
}

export function ExpertPanel({ experts, value, onSelect, ...props }: PanelProps & {
  experts: ExpertSummary[]; value: string; onSelect(id: string): void
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const [searchHeight, setSearchHeight] = useState<number>()
  const designAvailable = useDesignAvailable()
  const unavailableKey = useDesignUnavailableKey()
  const remote = windowTarget()?.transport === 'relay' && !designAvailable
  const general: ExpertSummary = { id: '', name: t('home.generalExpert'), description: t('home.generalExpertHint'), skills: [] }
  const mark = (expert: ExpertSummary) => inheritLocalization({ ...expert, selected: expert.id === value }, expert)
  // 内置两位固定在列表上方。选中别的专家、重开菜单，都不能把他们挤下去。
  const design = experts.find(expert => expert.id === 'monkeyai-design')
  const pinned = [general, ...(design ? [design] : [])].map(mark)
  const { ordered } = useMenuOrder(experts.filter(expert => expert.id !== 'monkeyai-design').map(mark), selectedFirst)
  const pinnedVisible = pinned.filter(e => matches(e, query))
  const others = ordered.filter(e => matches(e, query))
  const option = (expert: ExpertSummary) => <DropdownMenuRadioItem key={expert.id || 'general'} value={expert.id} disabled={props.disabled || (remote && expert.id === 'monkeyai-design')} closeOnClick={false} label={expert.name} className="capability-choice capability-expert-choice" title={remote && expert.id === 'monkeyai-design' ? t(unavailableKey) : expert.description}>
    <Initial name={expert.name} image={{ kind: 'expert', id: expert.id, path: expert.avatar_path }} />
    <span className="min-w-0 flex-1"><span className="capability-name">{expert.name}</span>
      {expert.missingKnowledgeAccess && <span className="capability-description">{t('settings.experts.missingKnowledge')}</span>}
      <span className="capability-description">{remote && expert.id === 'monkeyai-design' ? t(unavailableKey) : expert.description}</span>
    </span>
  </DropdownMenuRadioItem>

  return <Panel section="experts" disabled={props.disabled} onManage={props.onManage}>
    <Search section="experts" query={query} onChange={next => {
      // 在首个字符过滤掉条目前取自然高度，短目录不必撑满，长目录仍由可用空间限高。
      if (!query && next) setSearchHeight(listRef.current?.scrollHeight)
      setQuery(next)
    }} />
    <div ref={listRef} className="capability-list capability-expert-list" style={{ height: query ? searchHeight : undefined }}>
      {pinnedVisible.length > 0 && others.length > 0 && <p className="capability-section-label">{t('capabilities.experts.pinned')}</p>}
      <DropdownMenuRadioGroup value={value} aria-label={t('capabilities.experts.title')} onValueChange={id => { if (!remote || id !== 'monkeyai-design') onSelect(String(id)) }}>
        {pinnedVisible.map(option)}
        {others.map(option)}
      </DropdownMenuRadioGroup>
      {!pinnedVisible.length && !others.length && <p className="capability-empty">{t('capabilities.noMatches')}</p>}
    </div>
  </Panel>
}
