/**
 * [INPUT]: 依赖账号目录客户端、目录组树与筛选、知识库图标与文件类型图标、共享浮层和滚动条显隐、目录、阅读与原地编辑组件。
 * [OUTPUT]: 按回执到达时的窗口语言提示索引入队与操作失败。提供整个知识库页面，目录和正文独立滚动，按权限阅读与文档及文件夹操作、拖放排序与批量移动删除；批量入口用图标，选择摘要和动作分行，超限时按钮标明选择前几项。文档均可按内容写权限重命名，按正文编辑标志展示编辑入口，按目标目录导入原件，窄窗阅读时可返回所在目录。
 * 目录标题行承载文件夹与批量操作。固定路径栏为展开的原件预览提供操作位置。失败状态与更多菜单共用按内容写权限开放的重新学习操作。
 * [POS]: 知识库浏览边界；取得目录后才报告当前层级的条目数。单行页头按需展开简介，正文原地编辑并确认未保存离开，专注模式收起目录与页头。删除失败沿用当前窗口的错误译文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, LibraryIcon, Folder01Icon, FolderAddIcon, Upload01Icon, LockKeyIcon, CheckListIcon, Cancel01Icon, FolderTransferIcon, Delete02Icon, InformationCircleIcon, RefreshIcon } from '@hugeicons/core-free-icons'
import { KNOWLEDGE_DOCUMENT_STATUSES, KNOWLEDGE_BATCH_LIMIT } from '@monkeyai/protocol'
import type { KnowledgeBase, KnowledgeDocumentStatus, KnowledgeDocumentSummary } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import type { KnowledgeClient } from '@/services/knowledge-bases'
import { observeScrollActivity } from '@/shared/scroll-activity'
import { buildKnowledgeTree, filterKnowledgeTree, knowledgeNodePath } from '@/features/settings/knowledge-tree'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { KnowledgeBaseIcon } from '@/features/settings/KnowledgeBaseIcon'
import { toast } from 'sonner'
import { knowledgePermissions, knowledgeWrite, knowledgeWriteError } from '@/features/settings/knowledge-permissions'
import { DropdownMenuItem } from '@monkeyai/ui/components/dropdown-menu'
import { knowledgeDrop, knowledgeSelectableIds, type KnowledgeDropPosition } from '@/features/settings/knowledge-operations'
import { KnowledgeBatchDialog } from './KnowledgeBatchDialog'
import { ResourceActions, ResourceDialog } from '../ResourceEditor'
import { ResourceCreateButton } from '../ResourceList'
import { KnowledgeNodeNameDialog } from './KnowledgeBaseDialogs'
import { KnowledgeDocumentEditor, type KnowledgeDocumentEditorHandle } from './KnowledgeDocumentEditor'
import { KnowledgeBaseTree } from './KnowledgeBaseTree'
import { KnowledgeNodeIcon } from './KnowledgeFileMark'
import { KnowledgeDocumentPreview, KnowledgeDocumentStatus as DocumentStatus } from './KnowledgeDocumentPreview'
import { KnowledgeEmpty, KnowledgeError, KnowledgeLoading, KnowledgeRefresh, KnowledgeSearch } from './KnowledgeBaseListControls'
import { canEditKnowledgeDocument, isBinaryKnowledgeDocument } from '@/features/settings/knowledge-document-format'
import { KnowledgeImportDialog } from './KnowledgeImportDialog'

const learning = (items: KnowledgeDocumentSummary[]) => items.some(item => item.node_type !== 'folder' && (item.status === 'pending' || item.status === 'learning'))

export function KnowledgeBaseDetails({ client, kb, userId, onRefresh, accessError, editorRef, onProtectedChange }: {
  client: KnowledgeClient; kb: KnowledgeBase; userId: string; onRefresh?(): void; accessError?: unknown
  editorRef?: RefObject<KnowledgeDocumentEditorHandle | null>; onProtectedChange?(value: boolean): void
}) {
  const { t, i18n } = useTranslation()
  const permissions = knowledgePermissions(kb, userId)
  const readable = permissions.can_read && !accessError
  const writable = permissions.can_write_content && !accessError
  const versioned = kb.permissions !== undefined
  const load = useCallback((signal: AbortSignal) => readable ? client.directory(kb.id, signal) : Promise.resolve([]), [client, kb.id, readable])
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
  const [importing, setImporting] = useState<{ parentId: string | null } | null>(null)
  const [editing, setEditing] = useState<{ kind: 'document' | 'name'; node?: KnowledgeDocumentSummary; parentId?: string | null } | null>(null)
  const localEditorRef = useRef<KnowledgeDocumentEditorHandle>(null)
  const activeEditor = editorRef ?? localEditorRef
  const [focused, setFocused] = useState(false)
  const [deleting, setDeleting] = useState<KnowledgeDocumentSummary | null>(null)
  const [selecting, setSelecting] = useState(false), [checked, setChecked] = useState<Set<string>>(() => new Set())
  const [operation, setOperation] = useState<{ action: 'move' | 'delete'; ids: string[] } | null>(null)
  const [moving, setMoving] = useState(false)
  const movingRef = useRef(false), alive = useRef(true)
  const [dragId, setDragId] = useState<string | null>(null)
  const dragSource = useRef<string | null>(null), dragRevision = useRef<number | undefined>(undefined)
  const [dropTarget, setDropTarget] = useState<{ id: string | null; position: KnowledgeDropPosition } | null>(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => { setChecked(new Set()) }, [q, status])
  useEffect(() => {
    if (!state.data) return
    const existing = new Set(state.data.map(node => node.id))
    setChecked(current => new Set([...current].filter(id => existing.has(id))))
    setSelectedId(current => current && !existing.has(current) ? null : current)
  }, [state.data])
  const body = useRef<HTMLDivElement>(null)
  const [previewToolbar, setPreviewToolbar] = useState<HTMLDivElement | null>(null)
  const directory = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const stopBody = body.current && observeScrollActivity(body.current)
    const stopDirectory = directory.current && observeScrollActivity(directory.current)
    return () => { stopBody?.(); stopDirectory?.() }
  }, [readable, editing?.kind])
  const canWrite = writable && Boolean(state.data) && !state.error && !moving && !operation && !editing
  const canRestudy = writable && versioned && selected && selected.node_type !== 'folder'
  const restudyDisabled = !canWrite || state.loading
  async function restudy() {
    if (!canRestudy || restudyDisabled || movingRef.current) return
    movingRef.current = true
    setMoving(true)
    try {
      await client.restudyDocument(kb.id, selected.id)
      if (alive.current) {
        toast.success(i18n.t('settings.knowledgeBases.restudyQueued'))
        state.refresh()
      }
    } catch (error) {
      if (alive.current) {
        toast.error(knowledgeWriteError(error, i18n.t))
        onRefresh?.()
      }
    } finally {
      movingRef.current = false
      if (alive.current) setMoving(false)
    }
  }
  const restudyLabel = t('settings.knowledgeBases.restudy')
  const restudyAction = canRestudy && selected.status === 'failed' && <Button type="button" variant="secondary" size="xs"
    className="knowledge-restudy" aria-label={restudyLabel} title={restudyLabel} disabled={restudyDisabled} onClick={() => void restudy()}>
    <HugeiconsIcon icon={RefreshIcon} size={14} aria-hidden="true" /><span>{restudyLabel}</span>
  </Button>
  function selectRaw(id: string | null) { setSelectedId(id); if (body.current) body.current.scrollTop = 0 }
  function closeEditor() { setEditing(null); setFocused(false) }
  function select(id: string | null) {
    if (editing?.kind === 'document') {
      if (id === editing.node?.id) return
      activeEditor.current?.requestLeave(() => { closeEditor(); selectRaw(id) })
    } else selectRaw(id)
  }
  function editDocument(node?: KnowledgeDocumentSummary) {
    setSelecting(false); setChecked(new Set()); endDrag()
    setEditing({ kind: 'document', node, parentId })
    setFocused(window.matchMedia('(max-width: 760px)').matches)
  }
  function saved(nodeId?: string) { if (nodeId) selectRaw(nodeId); setQ(''); setStatus(''); state.refresh(); onRefresh?.() }
  function endDrag() { dragSource.current = null; setDragId(null); setDropTarget(null) }
  function dragOver(id: string | null, position: KnowledgeDropPosition) {
    const valid = canWrite && !filtered && dragSource.current && knowledgeDrop(tree, dragSource.current, id, position)
    setDropTarget(valid ? { id, position } : null)
    return Boolean(valid)
  }
  function drop(id: string | null, position: KnowledgeDropPosition) {
    const source = dragSource.current
    const input = source && knowledgeDrop(tree, source, id, position)
    const expectedRevision = dragRevision.current
    endDrag()
    if (!source || !input || !canWrite || filtered || movingRef.current) return
    movingRef.current = true; setMoving(true)
    void client.moveDocument(kb.id, source, { ...input, ...(versioned ? { expected_revision: expectedRevision } : {}) }).then(() => {
      if (alive.current) { select(source); state.refresh() }
    }).catch(error => { if (alive.current) { toast.error(knowledgeWriteError(error, i18n.t)); state.refresh(); onRefresh?.() } }).finally(() => {
      movingRef.current = false
      if (alive.current) setMoving(false)
    })
  }
  function toggleChecked(id: string) {
    setChecked(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else if (next.size < KNOWLEDGE_BATCH_LIMIT) next.add(id); return next })
  }
  const selectableIds = useMemo(() => selecting ? knowledgeSelectableIds(visibleTree, query, status) : [], [selecting, visibleTree, query, status])
  const exceedsLimit = selectableIds.length > KNOWLEDGE_BATCH_LIMIT
  const selectLabel = exceedsLimit ? t('settings.knowledgeBases.selectFirst', { count: KNOWLEDGE_BATCH_LIMIT }) : t('settings.knowledgeBases.selectAll')
  const navigationId = editing?.kind === 'document' ? editing.node?.id ?? editing.parentId : selectedId
  const navigationPath = navigationId ? knowledgeNodePath(tree, navigationId) : []
  const navigation = <nav className="knowledge-breadcrumb" aria-label={t('settings.knowledgeBases.location')}>
    <button type="button" onClick={() => select(null)}>{kb.name}</button>
    {navigationPath.map(node => <span key={node.id}><HugeiconsIcon icon={ArrowRight01Icon} size={12} aria-hidden="true" /><button type="button" aria-current={node.id === editing?.node?.id || (!editing && node.id === selected?.id) ? 'page' : undefined} onClick={() => select(node.id)} title={node.title}>{node.title}</button></span>)}
    {editing?.kind === 'document' && !editing.node && <span aria-current="page"><HugeiconsIcon icon={ArrowRight01Icon} size={12} aria-hidden="true" />{t('settings.knowledgeBases.createDocument')}</span>}
  </nav>
  return <>
      {!readable && editing?.kind !== 'document' ? <div className="knowledge-page">{accessError ? <KnowledgeError error={accessError} onRetry={() => onRefresh?.()} /> : <p role="status">{t('settings.knowledgeBases.noAccess')}</p>}<KnowledgeRefresh loading={false} onRefresh={() => { state.refresh(); onRefresh?.() }} /></div> : <div className="knowledge-page knowledge-detail" data-reading={selected && selected.node_type !== 'folder' && !editing && !selecting || undefined} data-focus={focused || undefined} data-editing={editing?.kind === 'document' || undefined}>
        <header className="knowledge-detail-header">
          <span className="knowledge-book" aria-hidden="true"><KnowledgeBaseIcon kb={kb} /></span>
          <div className="knowledge-detail-heading">
            <h1 title={kb.name}>{kb.name}</h1>
            {versioned && <span className="knowledge-detail-access">{t('settings.knowledgeBases.access.' + (permissions.can_manage_permissions ? 'owner' : permissions.effective_access_level || 'none'))}</span>}
            {kb.description?.trim() && <Popover>
              <PopoverTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="knowledge-detail-info" aria-label={t('settings.knowledgeBases.about', { name: kb.name })} />}>
                <HugeiconsIcon icon={InformationCircleIcon} size={16} strokeWidth={1.5} aria-hidden="true" />
              </PopoverTrigger>
              <PopoverContent align="start" sideOffset={10} className="knowledge-library-info">
                <PopoverTitle>{kb.name}</PopoverTitle>
                <PopoverDescription>{kb.description}</PopoverDescription>
              </PopoverContent>
            </Popover>}
          </div>
          <KnowledgeRefresh loading={state.loading} onRefresh={() => { state.refresh(); onRefresh?.() }} />
        </header>
        <div className="knowledge-detail-layout">
          <aside className="knowledge-directory">
            <div className="knowledge-directory-heading">
              <h2>{t('settings.knowledgeBases.directory')}</h2>
              {writable && <div className="knowledge-directory-tools">
                <Tooltip>
                  <TooltipTrigger render={<Button type="button" size="icon-sm" variant="ghost" disabled={!canWrite}
                    aria-label={t('settings.knowledgeBases.createFolder')} onClick={() => setEditing({ kind: 'name' })} />}>
                    <HugeiconsIcon icon={FolderAddIcon} size={16} strokeWidth={1.5} aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipContent>{t('settings.knowledgeBases.createFolder')}</TooltipContent>
                </Tooltip>
                <Button size="icon-sm" variant="ghost" className="knowledge-selection-toggle" disabled={!canWrite}
                  aria-label={t(selecting ? 'settings.common.cancel' : 'settings.knowledgeBases.batch')}
                  title={t(selecting ? 'settings.common.cancel' : 'settings.knowledgeBases.batch')} aria-expanded={selecting}
                  onClick={() => { setSelecting(!selecting); setChecked(new Set()) }}>
                  <HugeiconsIcon icon={selecting ? Cancel01Icon : CheckListIcon} size={16} strokeWidth={1.5} />
                </Button>
              </div>}
            </div>
            <KnowledgeSearch label={t('settings.knowledgeBases.searchDocuments')} value={q} onChange={setQ} />
            <Select value={status || 'all'} onValueChange={value => setStatus(value === 'all' ? '' : value as KnowledgeDocumentStatus)}>
              <SelectTrigger className="knowledge-directory-filter" aria-label={t('settings.knowledgeBases.status')}><SelectValue>{t(status ? 'settings.knowledgeBases.' + status : 'settings.knowledgeBases.allStatuses')}</SelectValue></SelectTrigger>
              <SelectContent><SelectItem value="all">{t('settings.knowledgeBases.allStatuses')}</SelectItem>{KNOWLEDGE_DOCUMENT_STATUSES.map(value => <SelectItem key={value} value={value}>{t('settings.knowledgeBases.' + value)}</SelectItem>)}</SelectContent>
            </Select>
            {selecting && <div className="knowledge-selection-toolbar" role="toolbar" aria-label={t('settings.knowledgeBases.batch')}>
              <div className="knowledge-selection-summary">
                <span title={t('settings.knowledgeBases.batchLimit', { count: KNOWLEDGE_BATCH_LIMIT })} aria-live="polite">{t('settings.knowledgeBases.checkedCount', { count: checked.size })}</span>
                <Button size="sm" variant="ghost" disabled={!canWrite}
                  aria-label={checked.size ? t('settings.knowledgeBases.clearSelection') : filtered && !exceedsLimit ? t('settings.knowledgeBases.selectVisible') : selectLabel}
                  onClick={() => setChecked(new Set(checked.size ? [] : selectableIds.slice(0, KNOWLEDGE_BATCH_LIMIT)))}>{checked.size ? t('settings.knowledgeBases.clearChecked') : selectLabel}</Button>
              </div>
              <div className="knowledge-selection-actions">
                <Button size="sm" variant="outline" disabled={!canWrite || !checked.size} onClick={() => setOperation({ action: 'move', ids: [...checked] })}><HugeiconsIcon icon={FolderTransferIcon} size={16} strokeWidth={1.5} />{t('settings.knowledgeBases.move')}</Button>
                <Button size="sm" variant="outline" className="knowledge-batch-delete" disabled={!canWrite || !checked.size} onClick={() => setOperation({ action: 'delete', ids: [...checked] })}><HugeiconsIcon icon={Delete02Icon} size={16} strokeWidth={1.5} />{t('settings.common.remove')}</Button>
              </div>
            </div>}
            <div ref={directory} className="knowledge-directory-scroll auto-hide-scrollbar">
              <button type="button" className="knowledge-tree-root" data-drop={dropTarget?.id === null ? 'inside' : undefined} onDragOver={event => { if (dragOver(null, 'inside')) event.preventDefault() }} onDrop={event => { event.preventDefault(); drop(null, 'inside') }} aria-current={!selected ? 'page' : undefined} onClick={() => select(null)}><HugeiconsIcon icon={LibraryIcon} size={17} /><span>{t('settings.knowledgeBases.allMaterials')}</span><span className="knowledge-tree-count">{state.data?.filter(node => node.node_type !== 'folder').length.toLocaleString(i18n.language) ?? '—'}</span></button>
              {state.loading && !state.data && <KnowledgeLoading documents />}
              {state.data && <KnowledgeBaseTree nodes={visibleTree} selectedId={selected?.id ?? null} filtered={filtered} onSelect={select}
                selection={selecting ? { ids: checked, disabled: !canWrite, toggle: toggleChecked } : undefined}
                drag={canWrite && !selecting && !filtered ? { id: dragId, target: dropTarget, start: id => { dragSource.current = id; dragRevision.current = knowledgeNodePath(tree, id).at(-1)?.revision; setDragId(id) }, end: endDrag, over: dragOver, drop } : undefined} />}
              {state.data && !visibleTree.length && <p className="knowledge-directory-empty">{t(filtered ? 'settings.resources.noMatches' : 'settings.knowledgeBases.emptyDocuments')}</p>}
            </div>
            <div className="knowledge-directory-footer">{writable ? <>
              <ResourceCreateButton disabled={!canWrite} label={t('settings.knowledgeBases.createDocument')} onClick={() => editDocument()} />
              <Button type="button" size="sm" variant="outline" disabled={!canWrite} onClick={() => setImporting({ parentId })}>
                <HugeiconsIcon icon={Upload01Icon} size={16} strokeWidth={1.6} aria-hidden="true" />{t('settings.knowledgeBases.importOriginal')}
              </Button>
            </> : <p className="knowledge-readonly"><HugeiconsIcon icon={LockKeyIcon} size={14} />{t('settings.knowledgeBases.readOnly')}</p>}</div>
          </aside>
          <section className="knowledge-detail-main" aria-label={t('settings.knowledgeBases.documents')}>
            {editing?.kind === 'document' ? <KnowledgeDocumentEditor ref={activeEditor} versioned={versioned} writeAllowed={writable} onFailure={onRefresh} key={editing.node?.id ?? 'new'} client={client} id={kb.id} documentId={editing.node?.id} parentId={editing.parentId} onClose={closeEditor} onSaved={saved} navigation={navigation} focused={focused} onFocusChange={() => setFocused(value => !value)} onProtectedChange={onProtectedChange} /> : <>
            <div className="knowledge-document-toolbar">
              {selected && selected.node_type !== 'folder' && <Button size="sm" variant="ghost" className="knowledge-back-directory" onClick={() => select(selected.parent_id ?? null)}>
                <HugeiconsIcon icon={LibraryIcon} size={16} aria-hidden="true" />{t('settings.knowledgeBases.directory')}
              </Button>}{navigation}
            <div className="knowledge-preview-slot" ref={setPreviewToolbar} />
            {selected && writable && <div className="knowledge-document-actions">
              {selected.node_type !== 'folder' && canEditKnowledgeDocument(selected) && <Button size="sm" variant="outline" disabled={!canWrite} onClick={() => editDocument(selected)}>{t('settings.common.edit')}</Button>}
              {canWrite && <ResourceActions name={selected.title} onDelete={selected.node_type !== 'folder' || !selected.children.length ? () => setDeleting(selected) : undefined}>
                <DropdownMenuItem onClick={() => setEditing({ kind: 'name', node: selected })}>{t('settings.knowledgeBases.rename')}</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setOperation({ action: 'move', ids: [selected.id] })}>{t('settings.knowledgeBases.move')}</DropdownMenuItem>
                {canRestudy && <DropdownMenuItem disabled={restudyDisabled} onClick={() => void restudy()}>{restudyLabel}</DropdownMenuItem>}
                {selected.node_type === 'folder' && selected.children.length > 0 && <DropdownMenuItem variant="destructive" onClick={() => setOperation({ action: 'delete', ids: [selected.id] })}>{t('settings.common.remove')}</DropdownMenuItem>}
              </ResourceActions>}
            </div>}
            </div>
            <div ref={body} className="knowledge-detail-scroll auto-hide-scrollbar">
              {Boolean(state.error) && <KnowledgeError error={state.error} onRetry={state.refresh} />}
              {selected && selected.node_type !== 'folder' ? <KnowledgeDocumentPreview key={selected.id} client={client} kbId={kb.id} doc={selected} toolbar={previewToolbar} restudyAction={restudyAction} /> : <div className="knowledge-folder-view">
                <header className="knowledge-reader-header"><div className="knowledge-reader-meta"><HugeiconsIcon icon={selected ? Folder01Icon : LibraryIcon} size={18} /><span>{t(selected ? 'settings.knowledgeBases.folder' : 'settings.knowledgeBases.allMaterials')}</span></div><h2>{selected?.title ?? kb.name}</h2>
                  {state.data && <p>{t('settings.knowledgeBases.entryCount', { count: children.length })}</p>}
                </header>
                {state.loading && !state.data ? <KnowledgeLoading documents /> : state.data && (children.length ? <ul className="knowledge-folder-list">{children.map(node => <li key={node.id}><button type="button" onClick={() => select(node.id)}><span className="knowledge-folder-icon"><KnowledgeNodeIcon node={node} size={24} /></span><span className="knowledge-folder-name"><strong>{node.title}</strong><small>{node.node_type === 'folder' ? t('settings.knowledgeBases.entryCount', { count: node.children.length }) : isBinaryKnowledgeDocument(node) ? node.file_type?.toUpperCase() : node.file_name || t('settings.knowledgeBases.textDocument')}</small></span>{node.node_type !== 'folder' && <DocumentStatus doc={node} />}<HugeiconsIcon icon={ArrowRight01Icon} size={16} /></button></li>)}</ul> : <KnowledgeEmpty filtered={filtered} title={t(filtered ? 'settings.resources.noMatches' : 'settings.knowledgeBases.emptyDocuments')} hint={t(filtered ? 'settings.knowledgeBases.searchHint' : writable ? 'settings.knowledgeBases.emptyDocumentsHint' : 'settings.knowledgeBases.emptyReadOnlyHint')} onClear={filtered ? () => { setQ(''); setStatus('') } : undefined} />)}
              </div>}
            </div>
            </>}
          </section>
        </div>
      </div>}
      {importing && writable && <KnowledgeImportDialog client={client} kbId={kb.id} parentId={importing.parentId} destination={importing.parentId ? [kb.name, ...knowledgeNodePath(tree, importing.parentId).map(node => node.title)].join(' / ') : kb.name} onClose={() => setImporting(null)} onSaved={id => { setImporting(null); saved(id) }} />}
      {operation && <KnowledgeBatchDialog versioned={versioned} writeAllowed={writable} onFailure={onRefresh} client={client} kbId={kb.id} tree={tree} ids={operation.ids} action={operation.action} onClose={() => setOperation(null)} onResult={result => { setChecked(new Set(result.failed.map(item => item.id))); state.refresh() }} />}
      {editing?.kind === 'name' && <KnowledgeNodeNameDialog versioned={versioned} writeAllowed={writable} onFailure={() => { state.refresh(); onRefresh?.() }} key={editing.node?.id ?? 'folder'} client={client} id={kb.id} node={editing.node} parentId={parentId} onClose={() => setEditing(null)} onSaved={saved} />}
      {deleting && <ResourceDialog title={t('settings.resources.deleteTitle', { name: deleting.title })} description={t(deleting.node_type === 'folder' ? 'settings.knowledgeBases.deleteFolderHint' : 'settings.knowledgeBases.deleteDocumentHint')} destructive valid={writable} formatFailure={knowledgeWriteError} onClose={() => setDeleting(null)} onSaved={() => { select(deleting.parent_id ?? null); state.refresh() }} onSave={() => knowledgeWrite(() => client.removeDocument(kb.id, deleting.id, versioned ? deleting.revision : undefined), onRefresh)} />}
  </>
}
