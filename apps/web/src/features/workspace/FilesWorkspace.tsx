/**
 * [INPUT]: 依赖会话文件记录、统一工作区状态、目录读取层、宿主目录打开接口、FileViewer 与 FileTreeResize。
 * [OUTPUT]: 合并目录和改动入口；左侧可收起、调宽文件树并按来源目录复制完整路径，目录随对话文件记录刷新；右侧复用内容、预览与差异，来源会话不变。
 * [POS]: WorkspacePanel 的唯一文件工具；重新打开文件或恢复面板时重读正文，树的显隐不卸载读取器，窄面板使用覆盖式目录。
 * 本机 HTML 从源码返回后，再点击文件树仍默认预览；显式变更筛选和远程文件保持原模式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { File01Icon, SidebarRight01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import type { SessionFileChange } from '@monkeyai/protocol'
import { host, windowTarget } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { isVideoPreviewPath } from '@/shared/file-preview'
import { FileViewer } from './FileViewer'
import { FilesPane } from './FilesPane'
import { FileTreeResize, fileTreeSizing } from './FileTreeResize'
import { buildFileTree, fileAncestors, fileTreePath, type TreeEntry } from './file-tree'
import { workspaceRelativePath } from './workspace-path'
import { useWorkspaceFiles } from './useWorkspaceFiles'
import { useWorkspacePanel, type FileSelection, type FileScope, type WorkspaceView } from './store'
import './files-workspace.css'

const previewMode = (path: string) => isVideoPreviewPath(path) || /\.(html?|md|markdown|svg|png|jpe?g|gif|webp|pdf|docx|pptx|xlsx)$/i.test(path) ? 'preview' as const : 'content' as const

export function FilesWorkspace(props: { scope: WorkspaceScope; cwd: string; files: SessionFileChange[]; view: WorkspaceView; active: boolean }) {
  const origin = props.view.files?.origin ?? props.view.directoryOrigin
  return <FilesWorkspaceBody key={JSON.stringify([props.scope, origin, props.cwd])} {...props} />
}

function FilesWorkspaceBody({ scope, cwd, files, view, active }: { scope: WorkspaceScope; cwd: string; files: SessionFileChange[]; view: WorkspaceView; active: boolean }) {
  const { t } = useTranslation()
  const origin = view.files?.origin ?? view.directoryOrigin
  const sessionId = origin?.sessionId ?? scope.sessionId
  cwd = origin?.cwd ?? cwd
  const fileScope = view.fileScope ?? 'all'
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [narrow, setNarrow] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const treeId = useId()
  const treeOpen = view.treeOpen ?? !narrow
  const searchQuery = query.trim()
  const filesRevision = useMemo(() => sessionId === scope.sessionId ? JSON.stringify(files) : '', [files, sessionId, scope.sessionId])
  const data = useWorkspaceFiles(sessionId, active, fileScope === 'all' ? searchQuery : '', filesRevision)
  const selected = view.files ? fileTreePath(view.files.path, cwd) : undefined
  const setTreeOpen = (open: boolean) => useWorkspacePanel.getState().setTreeOpen(scope, open)
  useLayoutEffect(() => {
    const element = container.current!
    const measure = () => { const width = element.getBoundingClientRect().width; if (width > 0) setNarrow(width < 600) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const changes = useMemo(() => {
    const session: TreeEntry[] = (sessionId === scope.sessionId ? files : []).map(file => ({ path: fileTreePath(file.path, cwd), kind: 'file', operation: file.operation,
      file: { source: 'session', path: file.path, fileRef: file.fileRef, toolCallId: file.toolCallId, messageId: file.messageId, origin, mode: 'changes' } }))
    const git: TreeEntry[] = (data.changes?.files ?? []).map(file => ({ path: fileTreePath(file.path, cwd), kind: 'file', operation: file.operation, staged: file.staged,
      file: { source: 'git', path: file.path, origin, mode: 'changes' } }))
    return { session, git }
  }, [files, data.changes, cwd, origin, sessionId, scope.sessionId])
  const metadata = useMemo(() => new Map([...changes.session, ...changes.git].map(entry => [entry.path, entry])), [changes])
  const entries = useMemo((): TreeEntry[] => {
    if (fileScope !== 'all') return changes[fileScope].filter(entry => entry.path.toLocaleLowerCase().includes(searchQuery.toLocaleLowerCase()))
    const items: TreeEntry[] = searchQuery ? (data.search.query === searchQuery ? data.search.data?.entries ?? [] : []).filter(entry => entry.kind === 'file').map(entry => ({ path: fileTreePath(entry.path, cwd), kind: entry.kind }))
      : Object.entries(data.directories).flatMap(([directory, state]) => (state.data?.entries ?? []).map(entry => ({ path: directory ? `${directory}/${entry.name}` : entry.name, kind: entry.kind })))
    if (!searchQuery && view.files && !items.some(entry => entry.path === selected)) items.push({ path: selected!, kind: 'file', file: view.files })
    return items.map(entry => ({ ...entry, operation: metadata.get(entry.path)?.operation, staged: metadata.get(entry.path)?.staged,
      file: entry.kind === 'file' ? entry.path === selected && view.files ? view.files : entry.file ?? { source: 'workspace', path: entry.path, origin, mode: previewMode(entry.path) } : undefined }))
  }, [fileScope, changes, searchQuery, data.search, data.directories, cwd, origin, view.files, selected, metadata])
  const outside = useMemo(() => entries.filter(entry => workspaceRelativePath(entry.path, cwd) === null), [entries, cwd])
  const nodes = useMemo(() => buildFileTree(entries.filter(entry => workspaceRelativePath(entry.path, cwd) !== null)), [entries, cwd])
  const outsideNodes = useMemo(() => buildFileTree(outside), [outside])
  const searchPaths = searchQuery ? JSON.stringify(entries.map(entry => entry.path)) : ''
  useEffect(() => {
    if (searchPaths) setExpanded(current => new Set([...current, ...(JSON.parse(searchPaths) as string[]).flatMap(fileAncestors)]))
  }, [searchPaths])
  // 外部打开文件时展开祖先；收起和搜索不会清空已有展开状态。
  useEffect(() => {
    const paths = [...(selected ? fileAncestors(selected) : []), ...fileAncestors(`${view.directory || ''}/_`)]
    setExpanded(current => new Set([...current, ...paths]))
  }, [selected, view.directory])
  const previousScope = useRef<FileScope | null>(null)
  useEffect(() => {
    if (previousScope.current === fileScope) return
    if (fileScope === 'git' && !data.changes) return
    previousScope.current = fileScope
    if (fileScope !== 'all') setExpanded(current => new Set([...current, ...changes[fileScope].flatMap(entry => fileAncestors(entry.path))]))
  }, [fileScope, changes, data.changes])
  useEffect(() => {
    if (fileScope === 'git' && data.changes?.git === false) useWorkspacePanel.getState().setFileScope(scope, 'all')
  }, [fileScope, data.changes?.git, scope])
  useEffect(() => {
    if (!active || fileScope !== 'all' || searchQuery) return
    for (const path of ['', ...expanded]) {
      if (workspaceRelativePath(path, cwd) === null) continue
      const state = data.directories[path]
      if (!state?.data && !state?.loading && !state?.error) void data.load(path)
      // 选中文件可能在后续分页，沿已知祖先继续读取到目标条目。
      const child = selected?.startsWith(path ? path + '/' : '') ? selected.slice(path ? path.length + 1 : 0).split('/')[0] : null
      if (child && state?.data?.nextOffset != null && !state.loading && !state.error && !state.data.entries.some(entry => entry.name === child)) void data.load(path, state.data.nextOffset)
    }
  }, [active, fileScope, searchQuery, expanded, selected, data.directories, data.load, cwd])
  const revealed = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!treeOpen || !selected || revealed.current === selected) return
    const row = [...container.current!.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(element => element.dataset.path === selected)
    if (row) { row.scrollIntoView?.({ block: 'nearest' }); revealed.current = selected }
  }, [selected, treeOpen, nodes, outsideNodes])
  const changeFile = view.files?.source !== 'workspace' ? view.files ?? undefined
    : (fileScope === 'session' ? changes.session.find(entry => entry.path === selected) : metadata.get(selected ?? ''))?.file
  const searching = fileScope === 'all' && Boolean(searchQuery)
  const loading = searching ? data.search.query !== searchQuery || !data.search.data && !data.search.error
    : data.changesLoading || Object.values(data.directories).some(state => state.loading)
  const error = searching ? Boolean(data.search.error) : fileScope === 'git' && data.changesError
  return <div ref={container} className="files-workspace" style={{ ...fileTreeSizing, ...(view.treeWidth !== undefined ? { '--files-tree-width': `${view.treeWidth}px` } : {}) } as CSSProperties} data-tree-open={treeOpen} data-narrow={narrow} onKeyDown={event => {
    if (!event.defaultPrevented && event.key === 'Escape' && narrow && treeOpen) { setTreeOpen(false); toggle.current?.focus() }
  }}>
    <Button ref={toggle} variant="ghost" size="icon-sm" className="files-tree-toggle" aria-label={t(treeOpen ? 'workspace.fileTree.collapse' : 'workspace.fileTree.expand')} aria-expanded={treeOpen} aria-controls={treeId} onClick={() => setTreeOpen(!treeOpen)}><HugeiconsIcon icon={SidebarRight01Icon} size={16} /></Button>
    {narrow && treeOpen && <button className="files-tree-scrim" aria-label={t('workspace.fileTree.collapse')} onClick={() => { setTreeOpen(false); toggle.current?.focus() }} />}
    <aside id={treeId} className="files-tree" hidden={!treeOpen} aria-label={t('workspace.fileTree.title')}>
      <FilesPane cwd={cwd} nodes={nodes} outsideNodes={outsideNodes} directories={data.directories} fileScope={fileScope} git={data.changes?.git === true} query={query} expanded={expanded} selected={selected} sessionId={sessionId} loading={loading} error={error} truncated={searching && data.search.data?.truncated}
        onOpenWorkspace={host.kind === 'electron' && windowTarget()?.transport !== 'relay' && cwd ? () => void (host.openDirectory ? host.openDirectory(cwd) : host.revealInFolder(cwd)).catch(error => notifyError(error)) : undefined}
        onScope={value => useWorkspacePanel.getState().setFileScope(scope, value)} onQuery={setQuery} onToggle={path => setExpanded(current => { const next = new Set(current); if (next.has(path)) next.delete(path); else next.add(path); return next })}
        onSelect={node => {
          if (node.file) {
            const previewHtml = fileScope === 'all' && /\.html?$/i.test(node.file.path) && host.kind === 'electron' && host.platform !== 'ohos' && host.browser && windowTarget()?.transport !== 'relay'
            useWorkspacePanel.getState().selectFile(scope, previewHtml ? { ...node.file, mode: 'preview' } : node.file, fileScope)
          }
          if (narrow) { setTreeOpen(false); toggle.current?.focus() }
        }} onLoad={(path, offset) => void data.load(path, offset)} onRefresh={data.refresh} />
      {active && treeOpen && !narrow && <FileTreeResize treeId={treeId} width={view.treeWidth} onResize={width => useWorkspacePanel.getState().setTreeWidth(scope, width)} />}
    </aside>
    <section className="files-reader" aria-label={t('files.viewMode')}>
      {view.files ? active && <FileViewer key={JSON.stringify([view.fileOpenRevision, view.files.origin, view.files.path, view.files.fileRef, view.files.source, view.files.toolCallId, view.files.messageId])} scope={scope} file={view.files} changeFile={changeFile} cwd={cwd} active embedded />
        : <><div className="files-reader-empty-header">{t('workspace.tabs.files')}</div><div className="file-panel-empty"><HugeiconsIcon icon={File01Icon} size={26} /><p>{t('workspace.fileTree.select')}</p></div></>}
    </section>
  </div>
}
