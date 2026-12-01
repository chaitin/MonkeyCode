/**
 * [INPUT]: 读取知识库授权快照的待审对象、生效授权与独立审核记录。仅生效授权进入权限表单。
 * [OUTPUT]: 共享受限时按已保存的直接授权判定降权或撤销。 用户列表与可折叠分组树编辑完整授权草稿；逐行展示已知继承权限，并向权限选择器提供对应的读屏说明，按 UTF-8 字节校验搜索，按原 ETag 保存。只在直接授权有改动时提交。混合回执按接收者展示授权结果。
 * [POS]: 个人知识库创建者的授权入口；根分组与普通分组均可授权，服务端拒绝时保留草稿。共享冲突按当前窗口语言显示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { ShareHistory, useShareHistory } from '../ResourceReviews'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ROOT_GROUP_ID, type GroupSummary, type KnowledgeAccessLevel, type KnowledgeGrant } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, Folder01Icon, Search01Icon } from '@hugeicons/core-free-icons'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@monkeyai/ui/components/input-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Tabs, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import type { KnowledgeClient } from '@/services/knowledge-bases'
import { useSettings } from '@/features/settings/store'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { knowledgeGrantInput, knowledgeGrantKey, knowledgeWriteError } from '@/features/settings/knowledge-permissions'
import { groupListUnsupported, groupTree, type GroupNode } from '@/features/settings/resource-groups'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { ResourcePolicyNotice, useResourcePolicy } from '../ResourcePolicy'
import { KEEP_RESOURCE_DIALOG_OPEN, ResourceDialog } from '../ResourceEditor'
import { ShareOutcomeList, type NamedShareOutcome } from './ShareOutcomeList'
import './knowledge-permissions.css'

const GROUP_SEARCH_LIMIT = 100
type PermissionGroup = GroupSummary & { grant: KnowledgeGrant }

export function KnowledgePermissionsDialog({ client, id, name, userId, onClose, onSaved }: {
  client: KnowledgeClient; id: string; name: string; userId: string; onClose(): void; onSaved(): void
}) {
  const { canExpand } = useResourcePolicy()
  const { t } = useTranslation()
  const load = useCallback(() => client.permissions(id), [client, id])
  const state = useKnowledgeQuery(load)
  const [edited, setEdited] = useState<KnowledgeGrant[] | null>(null)
  const draft = edited ?? state.data?.grants ?? []
  const [kind, setKind] = useState('user'), [query, setQuery] = useState('')
  const [results, setResults] = useState<KnowledgeGrant[]>([])
  const [searching, setSearching] = useState(false), [searchError, setSearchError] = useState(false)
  const [groupsUnsupported, setGroupsUnsupported] = useState(false)
  const groupCache = useRef<GroupSummary[] | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const treeId = useId()
  const [retry, setRetry] = useState(0)
  const searchUsers = useSettings(s => s.searchUsers), searchGroups = useSettings(s => s.searchGroups)
  const q = query.trim()
  const queryTooLong = new TextEncoder().encode(q).length > 200
  useEffect(() => { setEdited(null) }, [state.data])
  useEffect(() => {
    let active = true
    setResults([]); setSearchError(false); setGroupsUnsupported(false)
    if ((!q && kind === 'user') || queryTooLong) { setSearching(false); return }
    const groupResults = (groups: GroupSummary[]): KnowledgeGrant[] => groups.map(group => ({ id: `group:${group.id}`, group_id: group.id, group, access_level: 'read_only' }))
    if (kind === 'group' && !q && groupCache.current) {
      setResults(groupResults(groupCache.current)); setSearching(false); return
    }
    setSearching(true)
    const timer = setTimeout(() => {
      void (kind === 'user' ? searchUsers(q).then(users => users.filter(user => user.id !== userId).map(user => ({ id: `user:${user.id}`, user_id: user.id, user, access_level: 'read_only' as const })))
        : searchGroups(q, q ? GROUP_SEARCH_LIMIT : undefined).then(groups => { if (active && !q) groupCache.current = groups; return groupResults(groups) }))
        .then(value => { if (active) setResults(value) })
        .catch(error => {
          if (!active) return
          if (kind === 'group' && !q && groupListUnsupported(error)) setGroupsUnsupported(true)
          else setSearchError(true)
        })
        .finally(() => { if (active) setSearching(false) })
    }, 250)
    return () => { active = false; clearTimeout(timer) }
  }, [kind, q, queryTooLong, userId, searchUsers, searchGroups, retry])
  const grants = new Map(draft.map(grant => [knowledgeGrantKey(grant), grant]))
  const original = new Map(state.data?.grants.map(grant => [knowledgeGrantKey(grant), grant.access_level]))
  function canChoose(grant: KnowledgeGrant, level: string) {
    const saved = original.get(knowledgeGrantKey(grant))
    return canExpand || level === 'none' || level === saved || (level === 'read_only' && saved === 'read_write')
  }
  const changed = Boolean(edited && state.data && (grants.size !== state.data.grants.length ||
    state.data.grants.some(grant => grants.get(knowledgeGrantKey(grant))?.access_level !== grant.access_level)))
  // 已授权主体保留在所属分类，搜索、折叠或切换分类不能删改完整授权草稿。
  const known = [...new Map([...(state.data?.grants ?? []), ...results, ...draft].map(grant => [knowledgeGrantKey(grant), grant])).values()]
  const rows = known.filter(grant => kind === 'user' ? Boolean(grant.user_id) : !grant.user_id)
  const groups = new Map([...known.flatMap(grant => grant.group ? [grant.group] : []), ...(groupCache.current ?? [])].map(group => [group.id, group]))
  const listing = kind === 'group' && !query.trim()
  function label(grant: KnowledgeGrant) {
    return knowledgeGrantKey(grant) === 'all' ? groups.get(ROOT_GROUP_ID)?.name || t('settings.knowledgeBases.allUsers') : grant.user?.name || groups.get(grant.group_id ?? '')?.name || grant.group?.name || grant.user_id || grant.group_id || grant.id
  }
  const tree = listing ? groupTree(rows.map(grant => ({
    ...groups.get(grant.group_id ?? ROOT_GROUP_ID), id: grant.group_id ?? ROOT_GROUP_ID, name: label(grant), grant,
  }))) : []
  function inheritedAccess(grant: KnowledgeGrant) {
    if (knowledgeGrantKey(grant) === 'all') return undefined
    let access = grants.get('all')?.access_level
    if (grant.user_id) return access
    let parent = groups.get(grant.group_id ?? '')?.parent_id
    const seen = new Set([grant.group_id])
    while (parent && !seen.has(parent)) {
      seen.add(parent)
      const level = grants.get(parent === ROOT_GROUP_ID ? 'all' : `group:${parent}`)?.access_level
      if (level === 'read_write' || !access) access = level
      parent = groups.get(parent)?.parent_id
    }
    return access
  }
  function change(grant: KnowledgeGrant, value: string | null) {
    if (!value || !canChoose(grant, value)) return
    const key = knowledgeGrantKey(grant)
    setEdited(previous => {
      const current = previous ?? state.data?.grants ?? []
      const rest = current.filter(item => knowledgeGrantKey(item) !== key)
      if (value === 'none') return rest
      const updated = { ...grant, access_level: value as KnowledgeAccessLevel }
      return current.some(item => knowledgeGrantKey(item) === key) ? current.map(item => knowledgeGrantKey(item) === key ? updated : item) : [...rest, updated]
    })
  }
  function permissionRow(grant: KnowledgeGrant, branch?: { expanded: boolean; toggle(): void }) {
    const key = knowledgeGrantKey(grant), name = label(grant)
    const level = grants.get(key)?.access_level ?? 'none'
    const inherited = inheritedAccess(grant)
    const inheritKey = grant.user_id ? 'inheritedRootAccess' : 'inheritedAccess'
    const inheritedHint = inherited ? t('settings.knowledgeBases.' + inheritKey + 'Hint', { level: t('settings.knowledgeBases.access.' + inherited) }) : undefined
    const hintId = inherited ? treeId + '-inherited-' + encodeURIComponent(key) : undefined
    return <div className="knowledge-permissions-row" data-group={listing || undefined}>
      {listing ? <>
        {branch ? <button type="button" className="knowledge-permissions-disclosure" aria-expanded={branch.expanded} aria-controls={`${treeId}-${grant.group_id ?? ROOT_GROUP_ID}`} aria-label={t(`settings.knowledgeBases.${branch.expanded ? 'collapseGroup' : 'expandGroup'}`, { name })} onClick={branch.toggle}>
          <HugeiconsIcon icon={ArrowRight01Icon} size={14} aria-hidden="true" />
        </button> : <span className="knowledge-permissions-disclosure" aria-hidden="true" />}
        <HugeiconsIcon icon={Folder01Icon} size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
      </> : <span className="knowledge-permissions-avatar" data-group={Boolean(grant.group_id || grant.all_users) || undefined} aria-hidden="true">{Array.from(name)[0]?.toLocaleUpperCase()}</span>}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" title={name}><bdi>{name}</bdi></p>
        {grant.user?.email && <p className="truncate text-xs text-muted-foreground" title={grant.user.email}><bdi>{grant.user.email}</bdi></p>}
        {inheritedHint && <p className="text-xs text-muted-foreground" id={hintId}>{inheritedHint}</p>}
      </div>
      <Select value={level} onValueChange={value => change(grant, value)}>
        <SelectTrigger className="knowledge-permissions-access" data-unshared={level === 'none' || undefined} title={inheritedHint} aria-describedby={hintId} aria-label={t('settings.knowledgeBases.subjectPermission', { name })}>
          <SelectValue>{t(level === 'none' ? inherited ? 'settings.knowledgeBases.' + inheritKey : 'settings.knowledgeBases.unshared' : 'settings.knowledgeBases.access.' + level)}</SelectValue>
        </SelectTrigger>
        <SelectContent align="end">{['read_only', 'read_write', 'none'].map(value => <SelectItem key={value} value={value} disabled={!canChoose(grant, value)}>{t(value === 'none' ? inherited ? 'settings.knowledgeBases.' + inheritKey : 'settings.knowledgeBases.stopSharing' : 'settings.knowledgeBases.access.' + value)}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  }
  function renderGroups(nodes: GroupNode<PermissionGroup>[]): ReactNode {
    return nodes.map(({ group, children }) => {
      const expanded = !collapsed.has(group.id)
      return <li key={group.id} data-group-id={group.id}>
        {permissionRow(group.grant, children.length ? { expanded, toggle: () => setCollapsed(current => { const next = new Set(current); if (next.has(group.id)) next.delete(group.id); else next.add(group.id); return next }) } : undefined)}
        {children.length > 0 && <ul id={`${treeId}-${group.id}`} className="knowledge-permissions-children" hidden={!expanded}>{expanded && renderGroups(children)}</ul>}
      </li>
    })
  }
  const history = useShareHistory('kb', id)
  const [receipt, setReceipt] = useState<NamedShareOutcome[]>([])
  const searchLabel = t('settings.knowledgeBases.' + (kind === 'user' ? 'searchUsers' : 'searchGroups'))
  if (receipt.length) return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent><DialogHeader><DialogTitle>{t('settings.knowledgeBases.permissionsTitle', { name })}</DialogTitle></DialogHeader>
      <ShareOutcomeList items={receipt} />
      <DialogFooter><Button onClick={onClose}>{t('settings.resources.sharing.close')}</Button></DialogFooter>
    </DialogContent></Dialog>
  return <ResourceDialog title={t('settings.knowledgeBases.permissionsTitle', { name })}
    className="knowledge-permissions-dialog" onClose={onClose} onSaved={onSaved}
    loading={state.loading} error={state.error} reload={state.refresh} reloadOnFailure={() => false} valid={Boolean(state.data?.etag) && changed && draft.every(grant => canChoose(grant, grant.access_level))}
    formatFailure={knowledgeWriteError}
    onSave={async () => {
      if (!state.data?.etag) throw Error('precondition_required')
      const result = await client.savePermissions(id, draft.map(knowledgeGrantInput), state.data.etag)
      if (!result?.results?.some(item => item.status !== 'effective' && item.status !== 'revoked')) return
      const names = new Map(known.map(grant => [knowledgeGrantKey(grant), label(grant)]))
      const rows = result.results.map(item => {
        const key = item.subject_id === ROOT_GROUP_ID ? 'all' : item.subject_type + ':' + item.subject_id
        return { ...item, name: names.get(key) ?? item.subject_id }
      })
      setReceipt(rows)
      onSaved()
      return KEEP_RESOURCE_DIALOG_OPEN
    }}>
    <div className="knowledge-permissions-content">
      <ResourcePolicyNotice action="share" />
      <ShareHistory history={{ ...history, pending: history.pending ?? state.data?.pending_shares }} names={new Map(known.map(grant => [grant.user_id ? 'user/' + grant.user_id : 'group/' + (grant.group_id ?? ROOT_GROUP_ID), label(grant)]))} />
      <p className="text-sm text-muted-foreground">{t('settings.resources.sharing.replaceGrants')}</p>
      <div className="knowledge-permissions-toolbar">
        <InputGroup className="knowledge-permissions-search" data-search-field>
          <InputGroupAddon><HugeiconsIcon icon={Search01Icon} size={16} aria-hidden="true" /></InputGroupAddon>
          <InputGroupInput aria-label={searchLabel} aria-invalid={queryTooLong || undefined} aria-describedby={queryTooLong ? `${treeId}-search-error` : undefined} placeholder={searchLabel} value={query} maxLength={200} onChange={event => setQuery(event.target.value)} />
          {searching && <InputGroupAddon align="inline-end"><Spinner aria-label={t('settings.common.loading')} /></InputGroupAddon>}
        </InputGroup>
        <Tabs value={kind} onValueChange={value => { setKind(value); setQuery('') }}><TabsList>
          <TabsTrigger value="user">{t('settings.knowledgeBases.users')}</TabsTrigger>
          <TabsTrigger value="group">{t('settings.knowledgeBases.groups')}</TabsTrigger>
        </TabsList></Tabs>
      </div>
      {queryTooLong && <p id={`${treeId}-search-error`} role="alert" className="text-sm text-destructive">{t('settings.resources.sharing.queryTooLong')}</p>}
      {searchError && <p role="alert" className="text-sm text-destructive">{t('settings.common.loadError')} <button type="button" className="underline" onClick={() => setRetry(value => value + 1)}>{t('settings.resources.reload')}</button></p>}
      {groupsUnsupported && <p className="text-sm text-muted-foreground">{t('settings.resources.sharing.groupListUnsupported')}</p>}
      <ul className={'knowledge-permissions-list' + (listing ? ' knowledge-permissions-tree' : '')} aria-label={t(listing ? 'settings.resources.sharing.groupTree' : 'settings.knowledgeBases.permissionsList')}>
        {listing ? renderGroups(tree) : rows.map(grant => <li key={knowledgeGrantKey(grant)}>{permissionRow(grant)}</li>)}
        {!rows.length && !searching && !queryTooLong && !searchError && !groupsUnsupported && <li className="py-6 text-center text-sm text-muted-foreground">{t(query.trim() ? 'settings.resources.noMatches' : listing ? 'settings.resources.sharing.groupListEmpty' : 'settings.knowledgeBases.noGrants')}</li>}
      </ul>
    </div>
  </ResourceDialog>
}
