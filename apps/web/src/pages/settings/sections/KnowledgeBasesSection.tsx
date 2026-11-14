/**
 * [INPUT]: 依赖账号知识库客户端、执行设备默认偏好、分类标签、资料卡片、共享 Tooltip 及资源分享弹窗。
 * [OUTPUT]: 提供标题旁的用途提示、预留宽度的分类总数、搜索分页、新对话默认启用、按权限编辑与读写授权；首次统计加载留空，服务端未开放时显示空态，卡片交给宿主打开原生窗口。
 * [POS]: 设置中的账号资源分区；标题与操作直接衔接分类列表，切换账号重建视图，执行设备离线不影响查询。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useDeferredValue, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KNOWLEDGE_PAGE_SIZE } from '@monkeyai/protocol'
import type { KnowledgeBase, KnowledgeBasePage, ResourceCategory } from '@monkeyai/protocol'
import { Tabs, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { Button } from '@monkeyai/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { HugeiconsIcon } from '@hugeicons/react'
import { InformationCircleIcon } from '@hugeicons/core-free-icons'
import { useAuth } from '@/entities/account/store'
import { host } from '@/services/host'
import { errorMessage } from '@/shared/errors'
import { toast } from 'sonner'
import { useNavigate } from 'react-router'
import { useKnowledgeClient } from '@/features/settings/useKnowledgeClient'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { useSettings } from '@/features/settings/store'
import { ResourceSwitch } from '@/features/settings/ResourceToggle'
import { ResourceCreateButton } from '../ResourceList'
import { SectionHint, useSettingsData } from '../shared'
import { KnowledgeBaseCard } from './KnowledgeBaseCard'
import { KnowledgeBaseDialog } from './KnowledgeBaseDialogs'
import { KnowledgePermissionsDialog } from './KnowledgePermissionsDialog'
import { knowledgePermissions } from '@/features/settings/knowledge-permissions'
import { ResourceSharingDialog } from './ResourceSharingDialog'
import { KnowledgeEmpty, KnowledgeError, KnowledgeLoading, KnowledgePagination, KnowledgeRefresh, KnowledgeSearch } from './KnowledgeBaseListControls'
import './knowledge-bases.css'

const learning = (page: KnowledgeBasePage) => page.knowledge_bases.some(kb => kb.index_job_summary?.pending > 0 || kb.index_job_summary?.running > 0)

export function KnowledgeBasesSection() {
  const { t } = useTranslation()
  const account = useAuth(s => s.account)
  if (!account) return <SectionHint>{t('settings.common.loadError')}</SectionHint>
  return <KnowledgeBases key={account.user.id + '\n' + account.server.url} userId={account.user.id} serverUrl={account.server.url} />
}
function KnowledgeBases({ userId, serverUrl }: { userId: string; serverUrl: string }) {
  const { t } = useTranslation()
  const client = useKnowledgeClient(userId, serverUrl)
  const { config } = useSettingsData()
  const setDefault = useSettings(s => s.setKnowledgeBaseEnabled)
  const navigate = useNavigate()
  const [owner, setOwner] = useState<ResourceCategory>('team'), [q, setQ] = useState(''), [page, setPage] = useState(1)
  const query = useDeferredValue(q)
  const load = useCallback(() => client.list({ owner, q: query, page, page_size: KNOWLEDGE_PAGE_SIZE }), [client, owner, query, page])
  const state = useKnowledgeQuery(load, learning)
  // 分类总数不受搜索和翻页影响；服务端分页统计只需每类读取一条摘要。
  const loadCounts = useCallback(async () => Object.fromEntries(await Promise.all(RESOURCE_CATEGORIES.map(async owner => {
    const result = await client.list({ owner, page: 1, page_size: 1 })
    return [owner, result.total_count]
  }))) as Record<ResourceCategory, number>, [client])
  const counts = useKnowledgeQuery(loadCounts)
  const refresh = useCallback(() => { state.refresh(); counts.refresh() }, [state.refresh, counts.refresh])
  const unavailable = errorMessage(state.error) === 'knowledge_unavailable'
  const [editing, setEditing] = useState<{ id?: string; remove?: boolean } | null>(null)
  const [sharing, setSharing] = useState<KnowledgeBase | null>(null)
  useEffect(() => {
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])
  async function open(id: string) {
    try {
      if (host.knowledgeBases) await host.knowledgeBases.open({ userId, serverUrl }, id)
      else if (host.kind === 'electron') toast.error(t('settings.knowledgeBases.windowUnavailable'))
      else await navigate(`/knowledge-bases/${encodeURIComponent(id)}`)
    } catch (error) { toast.error(errorMessage(error)) }
  }
  return <div className="knowledge-page">
    <header className="knowledge-header">
      <div className="flex items-center gap-1.5">
        <h2 className="settings-section-title">{t('settings.sections.knowledgeBases')}</h2>
        {!unavailable && <Tooltip>
          <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label={t('settings.knowledgeBases.help')} />}>
            <HugeiconsIcon icon={InformationCircleIcon} className="size-4" aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start" sideOffset={8} className="max-w-[min(22rem,calc(100vw-2rem))] leading-relaxed">{t('settings.knowledgeBases.hint')}</TooltipContent>
        </Tooltip>}
      </div>
      {!unavailable && <div className="knowledge-header-actions"><KnowledgeRefresh loading={state.loading || counts.loading} onRefresh={refresh} /><ResourceCreateButton disabled={!state.data || Boolean(state.error)} label={t('settings.knowledgeBases.create')} onClick={() => setEditing({})} /></div>}
    </header>
    {!unavailable && <div className="knowledge-toolbar">
      <Tabs value={owner} onValueChange={value => { setOwner(value as ResourceCategory); setQ(''); setPage(1) }}><TabsList variant="line" aria-label={t('settings.resources.categoriesLabel')}>{RESOURCE_CATEGORIES.map(category => <TabsTrigger key={category} value={category} aria-label={t('settings.resources.categories.' + category)} className="gap-2">{t('settings.resources.categories.' + category)}<span aria-hidden="true" className="knowledge-category-count text-xs tabular-nums text-muted-foreground">{counts.data?.[category] ?? (counts.error ? '—' : '')}</span></TabsTrigger>)}</TabsList></Tabs>
      <KnowledgeSearch label={t('settings.knowledgeBases.search')} value={q} onChange={value => { setQ(value); setPage(1) }} />
    </div>}
    {state.loading && !state.data && <KnowledgeLoading />}
    {Boolean(state.error) && <KnowledgeError error={state.error} onRetry={refresh} />}
    {!unavailable && state.data && <>
      {state.data.knowledge_bases.length ? <ul className="knowledge-grid" aria-label={t('settings.sections.knowledgeBases')}>
        {state.data.knowledge_bases.map(kb => {
          const permissions = knowledgePermissions(kb, userId)
          const available = !state.error
          const selected = config?.resourcePreferences.knowledge_base_ids?.includes(kb.id) ?? false
          return <KnowledgeBaseCard key={kb.id} kb={kb} accessLabel={kb.permissions !== undefined ? t('settings.knowledgeBases.access.' + (permissions.can_manage_permissions ? 'owner' : permissions.can_read ? permissions.effective_access_level : 'none')) : undefined} onOpen={() => { void open(kb.id) }} onEdit={available && permissions.can_manage_knowledge_base ? () => setEditing({ id: kb.id }) : undefined} onShare={available && permissions.can_manage_permissions ? () => setSharing(kb) : undefined} onDelete={available && permissions.can_delete_knowledge_base ? () => setEditing({ id: kb.id, remove: true }) : undefined}
            defaultUse={<ResourceSwitch name={kb.name} label={t('settings.liveResources.defaultToggle', { name: kb.name })} checked={selected} disabled={!config || Boolean(state.error) || (kb.enabled === false && !selected)} save={enabled => setDefault(kb.id, enabled)} />} />
        })}
      </ul> : <KnowledgeEmpty filtered={Boolean(q)} title={t(q ? 'settings.resources.noMatches' : 'settings.knowledgeBases.empty')} hint={t(q ? 'settings.knowledgeBases.searchHint' : 'settings.knowledgeBases.emptyHint')} onClear={q ? () => { setQ(''); setPage(1) } : undefined} />}
      <KnowledgePagination page={page} total={state.data.total_count} onPage={setPage} />
    </>}
    {editing && <KnowledgeBaseDialog key={editing.id ?? 'new'} client={client} {...editing} onClose={() => setEditing(null)} onSaved={() => { if (!editing.id) { setOwner('mine'); setQ('') } setPage(1); refresh() }} />}
    {sharing && (sharing.permissions !== undefined ? <KnowledgePermissionsDialog key={sharing.id} client={client} id={sharing.id} name={sharing.name} userId={userId} onClose={() => { setSharing(null); refresh() }} onSaved={refresh} /> : <ResourceSharingDialog key={sharing.id} resource={{ kind: 'kb', id: sharing.id, name: sharing.name }} onClose={() => { setSharing(null); refresh() }} />)}
  </div>
}
