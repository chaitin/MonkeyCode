/**
 * [INPUT]: 读取账号知识库目录、作者摘要与成员写入策略。目录返回后按编号补齐缺行；读取失败时可单独展示作者摘要。
 * [OUTPUT]: 提供标题旁的用途提示、增删后仅重读受影响分类的总数、卡片与列表切换、搜索分页、新对话默认启用、按权限编辑与读写授权；首次统计加载留空，服务端未开放时显示空态，卡片交给宿主打开原生窗口。
 * [POS]: 设置中的账号资源分区；标题与操作直接衔接分类列表，切换账号重建视图，执行设备离线不影响查询。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DraftRows, DraftReadError, ResourceReviewContext } from '../ResourceReviews'
import { useCallback, useContext, useDeferredValue, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KNOWLEDGE_PAGE_SIZE } from '@monkeyai/protocol'
import type { KnowledgeBase, KnowledgeBasePage, ResourceCategory } from '@monkeyai/protocol'
import { Tabs, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { useAuth } from '@/entities/account/store'
import { host } from '@/services/host'
import { errorMessage } from '@/shared/errors'
import { toast } from 'sonner'
import { useNavigate } from 'react-router'
import { useKnowledgeClient } from '@/entities/account/useKnowledgeClient'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { useSettings } from '@/features/settings/store'
import { ResourceSwitch } from '@/features/settings/ResourceToggle'
import { useResourcePolicy } from '../ResourcePolicy'
import { ResourceCreateButton } from '../ResourceList'
import { ResourceHeader } from '../ResourceHeader'
import { ResourceLayout } from '../ResourceLayout'
import { ResourceToolbar } from '../ResourceToolbar'
import { SectionHint, useSettingsData } from '../shared'
import { KnowledgeBaseCard } from './KnowledgeBaseCard'
import { KnowledgeBaseDialog } from './KnowledgeBaseDialogs'
import { KnowledgePermissionsDialog } from './KnowledgePermissionsDialog'
import { knowledgePermissions } from '@/features/settings/knowledge-permissions'
import { ResourceSharingDialog } from './ResourceSharingDialog'
import { KnowledgeEmpty, KnowledgeError, KnowledgeLoading, KnowledgePagination, KnowledgeRefresh } from './KnowledgeBaseListControls'
import './knowledge-bases.css'

const learning = (page: KnowledgeBasePage) => page.knowledge_bases.some(kb => kb.has_effective_content !== false && (kb.index_job_summary?.pending > 0 || kb.index_job_summary?.running > 0))

function useKnowledgeCount(client: ReturnType<typeof useKnowledgeClient>, owner: ResourceCategory) {
  const load = useCallback(async () => (await client.list({ owner, page: 1, page_size: 1 })).total_count, [client, owner])
  return useKnowledgeQuery(load)
}

export function KnowledgeBasesSection() {
  const { t } = useTranslation()
  const account = useAuth(s => s.account)
  if (!account) return <SectionHint>{t('settings.common.loadError')}</SectionHint>
  return <KnowledgeBases key={account.user.id + '\n' + account.server.url} userId={account.user.id} serverUrl={account.server.url} />
}
function KnowledgeBases({ userId, serverUrl }: { userId: string; serverUrl: string }) {
  const { t } = useTranslation()
  const { canWrite, refresh: refreshPolicy } = useResourcePolicy()
  const client = useKnowledgeClient(userId, serverUrl)
  const { config } = useSettingsData()
  const setDefault = useSettings(s => s.setKnowledgeBaseEnabled)
  const navigate = useNavigate()
  const [owner, setOwner] = useState<ResourceCategory>('team'), [q, setQ] = useState(''), [page, setPage] = useState(1)
  const query = useDeferredValue(q)
  const { inventory } = useContext(ResourceReviewContext)
  const team = useKnowledgeCount(client, 'team'), mine = useKnowledgeCount(client, 'mine'), shared = useKnowledgeCount(client, 'shared')
  const authorRows = [...inventory.values()]
  const terms = query.trim().normalize('NFKC').toLocaleLowerCase().split(/\s+/u)
  const matchesName = (name: string) => terms.every(term => name.normalize('NFKC').toLocaleLowerCase().includes(term))
  // 本人目录是作者清单的子集。只有旧目录缺行或按修订名搜索时才跨页合并。
  const needsAliases = Boolean(query.trim()) && authorRows.some(row => row.effective && row.status && matchesName(row.name))
  const mergeInventory = owner === 'mine' && (needsAliases || (mine.data !== undefined && mine.data < inventory.size))
  const serverPage = mergeInventory ? 1 : page
  const load = useCallback(async (signal: AbortSignal) => {
    const params = { owner, q: query, page: serverPage, page_size: mergeInventory ? 100 : KNOWLEDGE_PAGE_SIZE }
    const first = await client.list(params)
    if (!mergeInventory) return first
    const rows = [...first.knowledge_bases]
    for (let next = 2; (next - 1) * params.page_size < first.total_count; next++) {
      if (signal.aborted) throw Error('aborted')
      const result = await client.list({ ...params, page: next })
      rows.push(...result.knowledge_bases)
    }
    return { ...first, knowledge_bases: rows }
  }, [client, owner, query, serverPage, mergeInventory])
  const state = useKnowledgeQuery(load, learning)
  const catalogRows = state.data?.knowledge_bases ?? []
  const catalogIds = new Set(catalogRows.map(kb => kb.id))
  const showInventory = state.data ? mergeInventory : owner === 'mine' && Boolean(state.error)
  const missing = showInventory ? authorRows.filter(row => !catalogIds.has(row.id) && matchesName(row.name)) : []
  const merged = [...missing, ...new Map(catalogRows.map(kb => [kb.id, kb])).values()]
  const rows = showInventory ? merged.slice((page - 1) * KNOWLEDGE_PAGE_SIZE, page * KNOWLEDGE_PAGE_SIZE) : catalogRows
  const total = mergeInventory ? merged.length : state.data?.total_count ?? 0
  const counts = { team, mine, shared }
  const refresh = useCallback(() => {
    refreshPolicy?.()
    state.refresh(); team.refresh(); mine.refresh(); shared.refresh()
  }, [refreshPolicy, state.refresh, team.refresh, mine.refresh, shared.refresh])
  const unavailable = errorMessage(state.error) === 'knowledge_unavailable'
  const [editing, setEditing] = useState<{ item?: KnowledgeBase; draftId?: string; remove?: boolean } | null>(null)
  const [sharing, setSharing] = useState<KnowledgeBase | null>(null)
  useEffect(() => {
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])
  function saved() {
    const created = !editing?.item && !editing?.draftId
    const nextPage = editing?.remove && rows.length === 1 ? Math.max(1, page - 1) : page
    if (created) {
      setOwner('mine'); setQ(''); setPage(1)
      if (owner === 'mine' && !query && page === 1) state.refresh()
      mine.refresh()
    } else {
      if (nextPage === page) state.refresh()
      else setPage(nextPage)
      if (editing.remove) counts[owner].refresh()
    }
  }
  async function open(id: string) {
    try {
      if (host.knowledgeBases) await host.knowledgeBases.open({ userId, serverUrl }, id)
      else if (host.kind === 'electron') toast.error(t('settings.knowledgeBases.windowUnavailable'))
      else await navigate(`/knowledge-bases/${encodeURIComponent(id)}`)
    } catch (error) { toast.error(errorMessage(error)) }
  }
  return <ResourceLayout className="knowledge-page">
    <ResourceHeader title={t('settings.sections.knowledgeBases')} hint={unavailable ? undefined : t('settings.knowledgeBases.hint')}
      actions={!unavailable && <><KnowledgeRefresh loading={state.loading || team.loading || mine.loading || shared.loading} onRefresh={refresh} /><ResourceCreateButton memberWrite disabled={!state.data || Boolean(state.error)} label={t('settings.knowledgeBases.create')} onClick={() => setEditing({})} /></>} />
    {!unavailable && <ResourceToolbar searchLabel={t('settings.knowledgeBases.search')} value={q} onChange={value => { setQ(value); setPage(1) }}>
      <Tabs value={owner} onValueChange={value => { setOwner(value as ResourceCategory); setQ(''); setPage(1) }}><TabsList aria-label={t('settings.resources.categoriesLabel')}>{RESOURCE_CATEGORIES.map(category => <TabsTrigger key={category} value={category} aria-label={t('settings.resources.categories.' + category)} className="gap-2">{t('settings.resources.categories.' + category)}<span aria-hidden="true" className="resource-category-count">{counts[category].data !== undefined ? Math.max(counts[category].data, category === 'mine' ? inventory.size : 0) : counts[category].error ? '—' : ''}</span></TabsTrigger>)}</TabsList></Tabs>
    </ResourceToolbar>}
    {!unavailable && owner === 'mine' && <DraftReadError />}
    {state.loading && !state.data && <KnowledgeLoading />}
    {Boolean(state.error) && <KnowledgeError error={state.error} onRetry={refresh} />}
    {!unavailable && (state.data || missing.length > 0) && <>
      {rows.length ? <ul className="knowledge-grid" aria-label={t('settings.sections.knowledgeBases')}>
        {rows.map(kb => {
          if ('effective' in kb) return <DraftRows key={kb.id} onEdit={canWrite ? draftId => setEditing({ draftId }) : undefined} rows={[kb]} />
          if (kb.has_effective_content === false) return <DraftRows key={kb.id} onEdit={canWrite ? draftId => setEditing({ draftId }) : undefined} rows={[{ id: kb.id, name: kb.name, status: kb.review_status, effective: false, approvalId: kb.approval_id, reason: kb.reason ?? '' }]} />
          const permissions = knowledgePermissions(kb, userId)
          const available = !state.error
          const selected = config?.resourcePreferences.knowledge_base_ids?.includes(kb.id) ?? false
          return <KnowledgeBaseCard key={kb.id} kb={kb} accessLabel={kb.permissions !== undefined ? t('settings.knowledgeBases.access.' + (permissions.can_manage_permissions ? 'owner' : permissions.can_read ? permissions.effective_access_level : 'none')) : undefined} onOpen={() => { void open(kb.id) }} onEdit={canWrite && available && permissions.can_manage_knowledge_base ? () => setEditing({ item: kb }) : undefined} onShare={available && permissions.can_manage_permissions ? () => setSharing(kb) : undefined} onDelete={available && permissions.can_delete_knowledge_base ? () => setEditing({ item: kb, remove: true }) : undefined}
            defaultUse={<ResourceSwitch name={kb.name} label={t('settings.liveResources.defaultToggle', { name: kb.name })} checked={selected} disabled={!config || Boolean(state.error) || (kb.enabled === false && !selected)} save={enabled => setDefault(kb.id, enabled)} />} />
        })}
      </ul> : <KnowledgeEmpty filtered={Boolean(q)} title={t(q ? 'settings.resources.noMatches' : 'settings.knowledgeBases.empty')} hint={t(q ? 'settings.knowledgeBases.searchHint' : 'settings.knowledgeBases.emptyHint')} onClear={q ? () => { setQ(''); setPage(1) } : undefined} />}
      {state.data && <KnowledgePagination page={page} total={total} onPage={setPage} />}
    </>}
    {editing && <KnowledgeBaseDialog key={editing.item?.id ?? editing.draftId ?? 'new'} client={client} id={editing.item?.id ?? editing.draftId} initial={editing.item} remove={editing.remove} onClose={() => setEditing(null)} onSaved={saved} />}
    {sharing && (sharing.permissions !== undefined ? <KnowledgePermissionsDialog key={sharing.id} client={client} id={sharing.id} name={sharing.name} userId={userId} onClose={() => { setSharing(null); refresh() }} onSaved={refresh} /> : <ResourceSharingDialog key={sharing.id} resource={{ kind: 'kb', id: sharing.id, name: sharing.name }} onClose={() => { setSharing(null); refresh() }} />)}
  </ResourceLayout>
}
