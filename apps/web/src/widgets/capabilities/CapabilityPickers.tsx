import { compareSkillNames, SKILL_BATCH_SIZE } from '@/features/settings/skill-library'
import { useAuth } from '@/entities/account/store'
import { groupResources, RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { Fragment, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon } from '@hugeicons/core-free-icons'
import { Input } from '@monkeyai/ui/components/input'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@monkeyai/ui/components/dropdown-menu'
import { notifyError } from '@/shared/notify-error'
import type { ExpertSummary, ResourceOwnership, ResourcePreferenceChange } from '@monkeyai/protocol'
import { ResourceSwitch } from '@/features/settings/ResourceToggle'
import { describeTool } from '@/entities/tool-call/presentation'
import type { CapabilityChoice, ToolConnection } from './capability-choices'

export type CapabilitySection = 'rules' | 'skills' | 'tools' | 'experts'
interface PanelProps {
  disabled?: boolean
  draft?: boolean
  loading?: boolean
  onManage(section: CapabilitySection): void
}
interface ChoiceProps extends PanelProps {
  onChange(change: ResourcePreferenceChange): Promise<void>
}

function Panel({ section, onManage, children }: Pick<PanelProps, 'onManage'> & { section: CapabilitySection; children: ReactNode }) {
  const { t } = useTranslation()
  return <div className="capability-panel">
    {children}
    <div className="capability-panel-footer">
      <DropdownMenuItem onClick={() => onManage(section)}>{t('capabilities.' + section + '.manage')}</DropdownMenuItem>
    </div>
  </div>
}

function Search({ section, query, onChange, summary }: { section: CapabilitySection; query: string; onChange(value: string): void; summary?: string }) {
  const { t } = useTranslation()
  return <div className="capability-search">
    <Input className="h-8 min-w-0 text-xs focus-visible:ring-1" value={query} onChange={e => onChange(e.target.value)} placeholder={t('capabilities.' + section + '.search')} aria-label={t('capabilities.' + section + '.search')} onKeyDown={event => {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        const menu = event.currentTarget.closest('[role="menu"]')
        const next = menu?.querySelector<HTMLElement>('[role="menuitemcheckbox"]:not([aria-disabled="true"]), [role="menuitemradio"]:not([aria-disabled="true"])')
          ?? menu?.querySelector<HTMLElement>('.capability-panel-footer [role="menuitem"]:not([aria-disabled="true"])')
        next?.focus()
      }
      if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation()
    }} />
    {summary && <span className="capability-count">{summary}</span>}
  </div>
}

function Issue({ value }: { value?: string }) {
  const { t } = useTranslation()
  return value ? <span className="capability-issue">{t('capabilities.issues.' + value)}</span> : null
}

function ResourceGroups<T extends ResourceOwnership>({ items, children }: { items: T[]; children(item: T): ReactNode }) {
  const { t } = useTranslation()
  const userId = useAuth(s => s.account?.user.id)
  const groups = groupResources(items, userId)
  return <>{RESOURCE_CATEGORIES.filter(category => groups[category].length).map(category => <section key={category} className="capability-origin-group">
    <p className="capability-section-label">{t('settings.resources.categories.' + category)}</p>
    {groups[category].map(children)}
  </section>)}</>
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
      <span className="capability-name">{item.name}</span>
      {item.description && <span className="capability-description">{item.description}</span>}
      <OriginLabel resource={item} />
      <Issue value={item.issue} />
    </span>
  </DropdownMenuCheckboxItem>
}

const matches = (item: Pick<CapabilityChoice, 'name' | 'description'>, query: string) => (item.name + ' ' + item.description).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())

export function RulesPanel({ items, ...props }: ChoiceProps & { items: CapabilityChoice[] }) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const visible = items.filter(item => matches(item, query))
  // 后台标为必选的规则没有开关，排在各自分组最前面，先说清楚哪些是关不掉的
  const rank = (item: CapabilityChoice) => (item.locked ? 0 : 1)
  const team = visible.filter(item => item.group === 'team').sort((a, b) => rank(a) - rank(b))
  const personal = visible.filter(item => item.group !== 'team').sort((a, b) => rank(a) - rank(b))
  const row = (item: CapabilityChoice) => item.locked
    ? <div key={item.id} className="capability-included" title={item.description}>
        <span className="min-w-0 flex-1"><span className="capability-name">{item.name}</span><span className="capability-description">{item.description}</span><Issue value={item.issue} /></span>
        <span className="capability-count">{t('capabilities.rules.required')}</span>
      </div>
    : <Choice key={item.id} item={item} disabled={props.disabled || props.loading} onChange={props.onChange} />
  return <Panel section="rules" onManage={props.onManage}>
    <Search section="rules" query={query} onChange={setQuery} />
    <div className="capability-list">
      {props.loading && <p className="capability-note">{t('session.loading')}</p>}
      {team.length > 0 && <section className="capability-supplied">
        <p className="capability-section-label">{t('capabilities.rules.team')}</p>
        {team.map(row)}
      </section>}
      {personal.length > 0 && <p className="capability-section-label">{t('capabilities.rules.personal')}</p>}
      {personal.map(row)}
      {!visible.length && !props.loading && <p className="capability-empty">{t(query ? 'capabilities.noMatches' : 'capabilities.rules.empty')}</p>}
    </div>
  </Panel>
}

export function SkillsPanel({ items, onUseSkill, ...props }: ChoiceProps & { items: CapabilityChoice[]; onUseSkill?(): void }) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(SKILL_BATCH_SIZE)
  const listRef = useRef<HTMLDivElement>(null)
  const filtered = items.filter(i => matches(i, query)).sort((a, b) => Number(b.selected) - Number(a.selected) || compareSkillNames(a, b))
  const visible = filtered.slice(0, limit)
  const selectedCount = visible.filter(i => i.selected).length
  return <Panel section="skills" onManage={props.onManage}>
    {onUseSkill && <DropdownMenuItem onClick={onUseSkill} className="capability-use-skill"><span>{t('capabilities.skills.use')}</span><span className="capability-count">/</span></DropdownMenuItem>}
    <Search section="skills" query={query} onChange={value => { setQuery(value); setLimit(SKILL_BATCH_SIZE); if (listRef.current) listRef.current.scrollTop = 0 }} />
    <div ref={listRef} data-composer-skills-scroll className="capability-list" onScroll={event => {
      const node = event.currentTarget
      if (node.scrollHeight - node.scrollTop - node.clientHeight <= 48 && limit < filtered.length) setLimit(Math.min(filtered.length, limit + SKILL_BATCH_SIZE))
    }}>
      {visible.map((item, index) => <Fragment key={item.id}>
        {index === 0 && item.selected && <p className="capability-section-label">{t('capabilities.skills.selected')}</p>}
        {!item.selected && index === selectedCount && selectedCount > 0 && <p className="capability-section-label">{t('capabilities.skills.additional')}</p>}
        <Choice item={item} disabled={props.loading || props.disabled} onChange={props.onChange} />
      </Fragment>)}
      {!visible.length && !props.loading && <p className="capability-empty">{t(query ? 'capabilities.noMatches' : 'capabilities.skills.empty')}</p>}
    </div>
  </Panel>
}

export function ToolsPanel({ builtin, connections, ...props }: ChoiceProps & { builtin: CapabilityChoice[]; connections: ToolConnection[] }) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<string[]>([])
  const translateBuiltin = (item: CapabilityChoice) => {
    const action = describeTool({ name: item.name, title: item.name }).action
    return action === 'other' ? item : { ...item, name: t('tools.actions.' + action), description: item.name }
  }
  const visibleBuiltin = builtin.map(translateBuiltin).filter(i => matches(i, query))
  const visibleConnections = connections.map(connection => connection.description === 'hostBrowser' ? { ...connection, name: t('browserControl.title'), description: t('browserControl.hint') } : connection).filter(c => matches(c, query) || c.tools.some(tool => matches(tool, query)))
  const total = builtin.filter(i => i.selected && !i.locked).length + connections.filter(c => c.selected).reduce((n, c) => n + c.tools.filter(i => i.selected && !i.locked).length, 0)
  const toggleGroup = (id: string) => setExpanded(ids => ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id])
  const builtinOpen = Boolean(query.trim()) || expanded.includes('builtin')
  return <Panel section="tools" onManage={props.onManage}>
    <Search section="tools" query={query} onChange={setQuery} summary={props.draft ? t('capabilities.tools.connectionCount', { count: connections.filter(c => c.selected).length }) : t('capabilities.selected', { count: total })} />
    <div className="capability-list">
      {props.draft && <p className="capability-note">{t('capabilities.tools.beforeStart')}</p>}
      {visibleBuiltin.length > 0 && <section className="capability-tool-group">
        <DropdownMenuItem closeOnClick={false} className="capability-group-trigger" aria-expanded={builtinOpen} onClick={() => toggleGroup('builtin')}>
          <HugeiconsIcon icon={ArrowDown01Icon} size={12} className={builtinOpen ? 'rotate-180' : ''} />
          <span>{t('capabilities.tools.builtin')}</span>
          <span className="capability-count">{t('capabilities.selected', { count: builtin.filter(i => i.selected && !i.locked).length })}</span>
        </DropdownMenuItem>
        {builtinOpen && <div className="capability-tool-children">{visibleBuiltin.map(item => <Choice key={item.id} item={item} disabled={props.loading || props.disabled} onChange={props.onChange} />)}</div>}
      </section>}
      <ResourceGroups items={visibleConnections}>{connection => {
        const open = Boolean(query.trim()) || expanded.includes(connection.id) || Boolean(connection.selected && connection.credential && !connection.credential.name)
        const tools = matches(connection, query) ? connection.tools : connection.tools.filter(tool => matches(tool, query))
        return <section key={connection.id} className="capability-tool-group">
          <div className="capability-connection">
            <DropdownMenuItem closeOnClick={false} className="capability-group-trigger" aria-expanded={open} onClick={() => toggleGroup(connection.id)}>
              <HugeiconsIcon icon={ArrowDown01Icon} size={12} className={open ? 'rotate-180' : ''} />
              <span className="min-w-0 flex-1"><span className="capability-name">{connection.name}</span>
                <span className="capability-description">{connection.credential?.name && <>{connection.credential.name} · </>}{connection.tools.length ? t('capabilities.selectedOf', { count: connection.tools.filter(i => i.selected && !i.locked).length, total: connection.tools.length }) : t('capabilities.tools.discover')}</span>
                <OriginLabel resource={connection} /><Issue value={connection.issue} />
              </span>
            </DropdownMenuItem>
            <ResourceSwitch name={connection.name} checked={connection.selected} disabled={connection.locked || props.loading || props.disabled} save={enabled => props.onChange({ ...connection.change!, enabled })} />
          </div>
          {open && <div className="capability-tool-children">
            {connection.credential && <CredentialChoices value={connection.credential} disabled={props.disabled || props.loading} onChange={change => {
              setExpanded(ids => ids.includes(connection.id) ? ids : [...ids, connection.id])
              return props.onChange(change)
            }} />}
            {tools.map(item => <Choice key={item.id} item={item} disabled={!connection.selected || props.loading || props.disabled} onChange={props.onChange} />)}
            {!tools.length && <p className="capability-note">{t('capabilities.tools.discover')}</p>}
          </div>}
        </section>
      }}</ResourceGroups>
      {!visibleBuiltin.length && !visibleConnections.length && !props.loading && <p className="capability-empty">{t(query ? 'capabilities.noMatches' : 'capabilities.tools.empty')}</p>}
    </div>
  </Panel>
}

function CredentialChoices({ value, disabled, onChange }: { value: NonNullable<ToolConnection['credential']>; disabled?: boolean; onChange: ChoiceProps['onChange'] }) {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  return <div className="mb-2 border-b pb-2">
    <p className="capability-section-label">{t('settings.credentials.select')}</p>
    <DropdownMenuRadioGroup value={value.selectedId} aria-label={t('settings.credentials.select')} onValueChange={credentialId => {
      setPending(true)
      void onChange({ kind: 'connector_credential', connectorId: value.connectorId, credentialId: String(credentialId) }).catch(notifyError).finally(() => setPending(false))
    }}>
      {value.choices.map(c => <DropdownMenuRadioItem key={c.id} value={c.id} label={c.name} closeOnClick={false} disabled={disabled || pending} className="min-w-0 text-xs"><span className="truncate">{c.name}</span></DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup>
    {!value.choices.length && <p className="capability-note">{t('settings.credentials.configureFirst')}</p>}
  </div>
}

export function ExpertPanel({ experts, value, onSelect, ...props }: PanelProps & {
  experts: ExpertSummary[]; value: string; onSelect(id: string): void
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const general: ExpertSummary = { id: '', name: t('home.generalExpert'), description: t('home.generalExpertHint'), skills: [] }
  const visible = experts.filter(e => matches(e, query))
  const showGeneral = matches(general, query)
  const option = (expert: ExpertSummary) => <DropdownMenuRadioItem key={expert.id} value={expert.id} disabled={props.disabled} closeOnClick={false} label={expert.name} className="capability-choice" title={expert.description}>
    <span className="capability-initial" aria-hidden="true">{expert.name.slice(0, 1).toLocaleUpperCase()}</span>
    <span className="min-w-0 flex-1"><span className="capability-name">{expert.name}</span>
      <span className="capability-description">{expert.description}</span><OriginLabel resource={expert} />
      {expert.skills.length > 0 && <span className="capability-description" title={expert.skills.map(s => s.name).join('、')}>{t('capabilities.experts.includes', { names: expert.skills.map(s => s.name).join('、') })}</span>}
    </span>
  </DropdownMenuRadioItem>

  return <Panel section="experts" onManage={props.onManage}>
    <Search section="experts" query={query} onChange={setQuery} />
    <div className="capability-list">
      <DropdownMenuRadioGroup value={value} aria-label={t('capabilities.experts.title')} onValueChange={id => onSelect(String(id))}>
        {showGeneral && option(general)}
        <ResourceGroups items={visible}>{option}</ResourceGroups>
      </DropdownMenuRadioGroup>
      {!showGeneral && !visible.length && <p className="capability-empty">{t('capabilities.noMatches')}</p>}
    </div>
  </Panel>
}
