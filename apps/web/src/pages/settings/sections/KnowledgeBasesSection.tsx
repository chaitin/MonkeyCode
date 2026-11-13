/**
 * [INPUT]: 依赖当前账号、知识库客户端、分类标签、知识库资料卡片及共享资源分享弹窗。
 * [OUTPUT]: 提供知识库分类、搜索分页、个人库编辑与分享；服务端未开放时收起操作并显示空态，卡片交给宿主打开原生窗口。
 * [POS]: 设置中的账号资源分区；切换账号重建视图，执行设备离线不影响查询。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useDeferredValue, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KNOWLEDGE_PAGE_SIZE } from '@monkeyai/protocol'
import type { KnowledgeBasePage, ResourceCategory } from '@monkeyai/protocol'
import { Tabs, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { useAuth } from '@/entities/account/store'
import { host } from '@/services/host'
import { errorMessage } from '@/shared/errors'
import { toast } from 'sonner'
import { useNavigate } from 'react-router'
import { useKnowledgeClient } from '@/features/settings/useKnowledgeClient'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { RESOURCE_CATEGORIES } from '@/features/settings/resources'
import { ResourceCreateButton } from '../ResourceList'
import { SectionHint } from '../shared'
import { KnowledgeBaseCard } from './KnowledgeBaseCard'
import { KnowledgeBaseDialog } from './KnowledgeBaseDialogs'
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
  const navigate = useNavigate()
  const [owner, setOwner] = useState<ResourceCategory>('team'), [q, setQ] = useState(''), [page, setPage] = useState(1)
  const query = useDeferredValue(q)
  const load = useCallback(() => client.list({ owner, q: query, page, page_size: KNOWLEDGE_PAGE_SIZE }), [client, owner, query, page])
  const state = useKnowledgeQuery(load, learning)
  const unavailable = errorMessage(state.error) === 'knowledge_unavailable'
  const [editing, setEditing] = useState<{ id?: string; remove?: boolean } | null>(null)
  const [sharing, setSharing] = useState<{ id: string; name: string } | null>(null)
  useEffect(() => {
    window.addEventListener('focus', state.refresh)
    return () => window.removeEventListener('focus', state.refresh)
  }, [state.refresh])
  async function open(id: string) {
    try {
      if (host.knowledgeBases) await host.knowledgeBases.open({ userId, serverUrl }, id)
      else if (host.kind === 'electron') toast.error(t('settings.knowledgeBases.windowUnavailable'))
      else await navigate(`/knowledge-bases/${encodeURIComponent(id)}`)
    } catch (error) { toast.error(errorMessage(error)) }
  }
  return <div className="knowledge-page">
    <header className="knowledge-header">
      <div><h2 className="settings-section-title">{t('settings.sections.knowledgeBases')}</h2>{!unavailable && <p>{t('settings.knowledgeBases.hint')}</p>}</div>
      {!unavailable && <div className="knowledge-header-actions"><KnowledgeRefresh loading={state.loading} onRefresh={state.refresh} /><ResourceCreateButton disabled={!state.data || Boolean(state.error)} label={t('settings.knowledgeBases.create')} onClick={() => setEditing({})} /></div>}
    </header>
    {!unavailable && <div className="knowledge-toolbar">
      <Tabs value={owner} onValueChange={value => { setOwner(value as ResourceCategory); setQ(''); setPage(1) }}><TabsList variant="line" aria-label={t('settings.resources.categoriesLabel')}>{RESOURCE_CATEGORIES.map(category => <TabsTrigger key={category} value={category}>{t('settings.resources.categories.' + category)}</TabsTrigger>)}</TabsList></Tabs>
      <KnowledgeSearch label={t('settings.knowledgeBases.search')} value={q} onChange={value => { setQ(value); setPage(1) }} />
    </div>}
    {state.loading && !state.data && <KnowledgeLoading />}
    {Boolean(state.error) && <KnowledgeError error={state.error} onRetry={state.refresh} />}
    {!unavailable && state.data && <>
      {state.data.knowledge_bases.length ? <ul className="knowledge-grid" aria-label={t('settings.sections.knowledgeBases')}>
        {state.data.knowledge_bases.map(kb => {
          const writable = kb.ownership_type === 'user' && kb.user?.id === userId && !state.error
          return <KnowledgeBaseCard key={kb.id} kb={kb} onOpen={() => { void open(kb.id) }} onEdit={writable ? () => setEditing({ id: kb.id }) : undefined} onShare={writable ? () => setSharing(kb) : undefined} onDelete={writable ? () => setEditing({ id: kb.id, remove: true }) : undefined} />
        })}
      </ul> : <KnowledgeEmpty filtered={Boolean(q)} title={t(q ? 'settings.resources.noMatches' : 'settings.knowledgeBases.empty')} hint={t(q ? 'settings.knowledgeBases.searchHint' : 'settings.knowledgeBases.emptyHint')} onClear={q ? () => { setQ(''); setPage(1) } : undefined} />}
      <KnowledgePagination page={page} total={state.data.total_count} onPage={setPage} />
    </>}
    {editing && <KnowledgeBaseDialog key={editing.id ?? 'new'} client={client} {...editing} onClose={() => setEditing(null)} onSaved={() => { if (!editing.id) { setOwner('mine'); setQ('') } setPage(1); state.refresh() }} />}
    {sharing && <ResourceSharingDialog key={sharing.id} resource={{ kind: 'kb', id: sharing.id, name: sharing.name }} onClose={() => { setSharing(null); state.refresh() }} />}
  </div>
}
