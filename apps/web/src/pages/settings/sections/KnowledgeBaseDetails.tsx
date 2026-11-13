/**
 * [INPUT]: 依赖账号目录客户端、目录组树与筛选、共享滚动条显隐、弹窗、目录和正文组件。
 * [OUTPUT]: 提供整个知识库页面，目录和正文独立滚动，按需阅读与个人库文档及文件夹操作。
 * [POS]: 知识库浏览边界；原生窗口或浏览器路由承载，只有写入表单使用弹窗。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, LibraryIcon, File01Icon, Folder01Icon, FolderAddIcon, LockKeyIcon } from '@hugeicons/core-free-icons'
import { KNOWLEDGE_DOCUMENT_STATUSES } from '@monkeyai/protocol'
import type { KnowledgeBase, KnowledgeDocumentStatus, KnowledgeDocumentSummary } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import type { KnowledgeClient } from '@/services/knowledge-bases'
import { observeScrollActivity } from '@/shared/scroll-activity'
import { buildKnowledgeTree, filterKnowledgeTree, knowledgeNodePath } from '@/features/settings/knowledge-tree'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { ResourceDialog } from '../ResourceEditor'
import { ResourceCreateButton } from '../ResourceList'
import { KnowledgeDocumentDialog, KnowledgeFolderDialog } from './KnowledgeBaseDialogs'
import { KnowledgeBaseTree } from './KnowledgeBaseTree'
import { KnowledgeDocumentPreview, KnowledgeDocumentStatus as DocumentStatus } from './KnowledgeDocumentPreview'
import { KnowledgeEmpty, KnowledgeError, KnowledgeLoading, KnowledgeRefresh, KnowledgeSearch } from './KnowledgeBaseListControls'

const learning = (items: KnowledgeDocumentSummary[]) => items.some(item => item.node_type !== 'folder' && (item.status === 'pending' || item.status === 'learning'))

export function KnowledgeBaseDetails({ client, kb, userId }: {
  client: KnowledgeClient; kb: KnowledgeBase; userId: string
}) {
  const { t } = useTranslation()
  const writable = kb.ownership_type === 'user' && kb.user?.id === userId
  const load = useCallback((signal: AbortSignal) => client.directory(kb.id, signal), [client, kb.id])
  const state = useKnowledgeQuery(load, learning)
  const tree = useMemo(() => buildKnowledgeTree(state.data ?? []), [state.data])
  const [q, setQ] = useState(''), [status, setStatus] = useState<KnowledgeDocumentStatus | ''>('')
  const query = useDeferredValue(q)
  const filtered = Boolean(query.trim() || status)
  const visibleTree = useMemo(() => filterKnowledgeTree(tree, query, status), [tree, query, status])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const path = selectedId ? knowledgeNodePath(tree, selectedId) : []
  const selected = path.at(-1)
  const parentId = selected?.node_type === 'folder' ? selected.id : selected?.parent_id ?? null
  const visibleFolder = selectedId ? knowledgeNodePath(visibleTree, selectedId).at(-1) : undefined
  const children = selected ? visibleFolder?.children ?? [] : visibleTree
  const [editing, setEditing] = useState<{ kind: 'document' | 'folder'; node?: KnowledgeDocumentSummary } | null>(null)
  const [deleting, setDeleting] = useState<KnowledgeDocumentSummary | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const directory = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const stopBody = observeScrollActivity(body.current!)
    const stopDirectory = observeScrollActivity(directory.current!)
    return () => { stopBody(); stopDirectory() }
  }, [])
  const canWrite = writable && Boolean(state.data) && !state.error
  function select(id: string | null) { setSelectedId(id); if (body.current) body.current.scrollTop = 0 }
  function saved(nodeId?: string) { if (nodeId) select(nodeId); setQ(''); setStatus(''); state.refresh() }
  return <>
      <div className="knowledge-page knowledge-detail">
        <header className="knowledge-detail-header">
          <span className="knowledge-book" aria-hidden="true"><HugeiconsIcon icon={LibraryIcon} size={22} strokeWidth={1.5} /></span>
          <div className="knowledge-detail-heading"><h1>{kb.name}</h1><p>{kb.description || t('settings.knowledgeBases.noDescription')}</p></div>
          <KnowledgeRefresh loading={state.loading} onRefresh={state.refresh} />
        </header>
        <div className="knowledge-detail-layout">
          <aside className="knowledge-directory">
            <div className="knowledge-directory-heading"><h2>{t('settings.knowledgeBases.directory')}</h2></div>
            <KnowledgeSearch label={t('settings.knowledgeBases.searchDocuments')} value={q} onChange={setQ} />
            <Select value={status || 'all'} onValueChange={value => setStatus(value === 'all' ? '' : value as KnowledgeDocumentStatus)}>
              <SelectTrigger className="knowledge-directory-filter" aria-label={t('settings.knowledgeBases.status')}><SelectValue>{t(status ? 'settings.knowledgeBases.' + status : 'settings.knowledgeBases.allStatuses')}</SelectValue></SelectTrigger>
              <SelectContent><SelectItem value="all">{t('settings.knowledgeBases.allStatuses')}</SelectItem>{KNOWLEDGE_DOCUMENT_STATUSES.map(value => <SelectItem key={value} value={value}>{t('settings.knowledgeBases.' + value)}</SelectItem>)}</SelectContent>
            </Select>
            <div ref={directory} className="knowledge-directory-scroll auto-hide-scrollbar">
              <button type="button" className="knowledge-tree-root" aria-current={!selected ? 'page' : undefined} onClick={() => select(null)}><HugeiconsIcon icon={LibraryIcon} size={17} /><span>{t('settings.knowledgeBases.allMaterials')}</span><span className="knowledge-tree-count">{state.data?.filter(node => node.node_type !== 'folder').length ?? '—'}</span></button>
              {state.loading && !state.data && <KnowledgeLoading documents />}
              {state.data && <KnowledgeBaseTree nodes={visibleTree} selectedId={selected?.id ?? null} filtered={filtered} onSelect={select} />}
              {state.data && !visibleTree.length && <p className="knowledge-directory-empty">{t(filtered ? 'settings.resources.noMatches' : 'settings.knowledgeBases.emptyDocuments')}</p>}
            </div>
            <div className="knowledge-directory-footer">{writable ? <>
              <Button size="sm" variant="ghost" disabled={!canWrite} onClick={() => setEditing({ kind: 'folder' })}><HugeiconsIcon icon={FolderAddIcon} size={16} />{t('settings.knowledgeBases.createFolder')}</Button>
              <ResourceCreateButton disabled={!canWrite} label={t('settings.knowledgeBases.createDocument')} onClick={() => setEditing({ kind: 'document' })} />
            </> : <p className="knowledge-readonly"><HugeiconsIcon icon={LockKeyIcon} size={14} />{t('settings.knowledgeBases.readOnly')}</p>}</div>
          </aside>
          <section className="knowledge-detail-main" aria-label={t('settings.knowledgeBases.documents')}>
            <nav className="knowledge-breadcrumb" aria-label={t('settings.knowledgeBases.location')}>
              <button type="button" onClick={() => select(null)}>{kb.name}</button>
              {path.map(node => <span key={node.id}><HugeiconsIcon icon={ArrowRight01Icon} size={12} aria-hidden="true" /><button type="button" aria-current={node.id === selected?.id ? 'page' : undefined} onClick={() => select(node.id)} title={node.title}>{node.title}</button></span>)}
            </nav>
            <div ref={body} className="knowledge-detail-scroll auto-hide-scrollbar">
              {Boolean(state.error) && <KnowledgeError error={state.error} onRetry={state.refresh} />}
              {selected && selected.node_type !== 'folder' ? <KnowledgeDocumentPreview key={selected.id} client={client} kbId={kb.id} doc={selected} onEdit={canWrite ? () => setEditing({ kind: 'document', node: selected }) : undefined} onDelete={canWrite ? () => setDeleting(selected) : undefined} /> : <div className="knowledge-folder-view">
                <header className="knowledge-reader-header"><div className="knowledge-reader-meta"><HugeiconsIcon icon={selected ? Folder01Icon : LibraryIcon} size={18} /><span>{t(selected ? 'settings.knowledgeBases.folder' : 'settings.knowledgeBases.allMaterials')}</span></div><h2>{selected?.title ?? kb.name}</h2>
                  <p>{t('settings.knowledgeBases.entryCount', { count: children.length })}</p>
                  {selected && canWrite && <div className="knowledge-reader-actions"><Button variant="outline" size="sm" onClick={() => setEditing({ kind: 'folder', node: selected })}>{t('settings.knowledgeBases.renameFolder')}</Button><Button variant="ghost" size="sm" disabled={selected.children.length > 0} title={selected.children.length ? t('settings.knowledgeBases.nonemptyFolder') : undefined} onClick={() => setDeleting(selected)}>{t('settings.common.remove')}</Button></div>}
                </header>
                {state.loading && !state.data ? <KnowledgeLoading documents /> : state.data && (children.length ? <ul className="knowledge-folder-list">{children.map(node => <li key={node.id}><button type="button" onClick={() => select(node.id)}><span className="knowledge-folder-icon"><HugeiconsIcon icon={node.node_type === 'folder' ? Folder01Icon : File01Icon} size={22} strokeWidth={1.5} /></span><span className="knowledge-folder-name"><strong>{node.title}</strong><small>{node.node_type === 'folder' ? t('settings.knowledgeBases.entryCount', { count: node.children.length }) : node.file_name || t('settings.knowledgeBases.textDocument')}</small></span>{node.node_type !== 'folder' && <DocumentStatus doc={node} />}<HugeiconsIcon icon={ArrowRight01Icon} size={16} /></button></li>)}</ul> : <KnowledgeEmpty filtered={filtered} title={t(filtered ? 'settings.resources.noMatches' : 'settings.knowledgeBases.emptyDocuments')} hint={t(filtered ? 'settings.knowledgeBases.searchHint' : writable ? 'settings.knowledgeBases.emptyDocumentsHint' : 'settings.knowledgeBases.emptyReadOnlyHint')} onClear={filtered ? () => { setQ(''); setStatus('') } : undefined} />)}
              </div>}
            </div>
          </section>
        </div>
      </div>
      {editing?.kind === 'document' && <KnowledgeDocumentDialog key={editing.node?.id ?? 'new'} client={client} id={kb.id} documentId={editing.node?.id} parentId={parentId} onClose={() => setEditing(null)} onSaved={saved} />}
      {editing?.kind === 'folder' && <KnowledgeFolderDialog key={editing.node?.id ?? 'folder'} client={client} id={kb.id} folder={editing.node} parentId={parentId} onClose={() => setEditing(null)} onSaved={saved} />}
      {deleting && <ResourceDialog title={t('settings.resources.deleteTitle', { name: deleting.title })} description={t(deleting.node_type === 'folder' ? 'settings.knowledgeBases.deleteFolderHint' : 'settings.knowledgeBases.deleteDocumentHint')} destructive onClose={() => setDeleting(null)} onSaved={() => { select(deleting.parent_id ?? null); state.refresh() }} onSave={() => client.removeDocument(kb.id, deleting.id)} />}
  </>
}
