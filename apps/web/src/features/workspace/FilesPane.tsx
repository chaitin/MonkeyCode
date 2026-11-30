/**
 * [INPUT]: 依赖共享按钮、完整值复制按钮、路径规则、组合搜索框、文件图标、滚动监听、目录树节点、分页状态与调用方的来源目录和选择状态。
 * [OUTPUT]: 展示依阅读方向用方向键展开或收起的目录树、文件类型图标、范围说明与分页重试；文件、文件夹和来源目录可复制完整路径并通知结果，复制不触发选择或展开；滚动条空闲时隐藏，图片拖动保留来源会话。
 * [POS]: FilesWorkspace 的目录栏。文件选择和展开回调由外层持有，文件正文交给读取器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, ArrowRight01Icon, Folder01Icon, FolderOpenIcon, RefreshIcon, Search01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@monkeyai/ui/components/input-group'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { ToolCopyButton } from '@/shared/ui/ToolCopyButton'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import { observeScrollActivity } from '@/shared/scroll-activity'
import { isWorkspaceImagePath, serializeWorkspaceImageDrag, WORKSPACE_IMAGE_DRAG_TYPE } from '@/shared/workspace-image-drag'
import type { FileScope } from './store'
import type { FileTreeNode } from './file-tree'
import type { DirectoryState } from './useWorkspaceFiles'
import { workspaceAbsolutePath } from './workspace-path'

export function FilesPane({ cwd, nodes, outsideNodes = [], directories, fileScope, git, query, expanded, selected, sessionId, loading, error, truncated, onScope, onQuery, onToggle, onSelect, onLoad, onRefresh, onOpenWorkspace }: {
  cwd: string; nodes: FileTreeNode[]; outsideNodes?: FileTreeNode[]; directories: Record<string, DirectoryState>; fileScope: FileScope; git: boolean
  query: string; expanded: Set<string>; selected?: string; sessionId: string; loading: boolean; error: boolean; truncated?: boolean
  onScope(scope: FileScope): void; onQuery(query: string): void; onToggle(path: string): void
  onSelect(node: FileTreeNode): void; onLoad(path: string, offset?: number): void; onRefresh(): void; onOpenWorkspace?(): void
}) {
  const { t, i18n } = useTranslation()
  const tree = useRef<HTMLUListElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => observeScrollActivity(scroller.current!), [])
  const [focused, setFocused] = useState<string | undefined>(undefined)
  const visiblePaths: string[] = []
  const collect = (items: FileTreeNode[]) => { for (const node of items) { if (node.kind !== 'symlink') visiblePaths.push(node.path); if (expanded.has(node.path)) collect(node.children) } }
  collect(nodes)
  collect(outsideNodes)
  const focusPath = focused && visiblePaths.includes(focused) ? focused : selected && visiblePaths.includes(selected) ? selected : visiblePaths[0]
  const scopeLabel = (value: FileScope) => t('workspace.fileTree.' + value)
  const copyPathButton = (path: string, name: string, className?: string) => <ToolCopyButton key={path} text={path} className={className} label={`${t('files.copyFullPath')}: ${name}`} tooltipSide="bottom"
    onCopyResult={copied => { if (copied) toast.success(i18n.t('files.pathCopied')); else toast.error(i18n.t('files.reference.copyFailed')) }} />
  const keyboard = (event: KeyboardEvent<HTMLButtonElement>, node: FileTreeNode) => {
    const rows = [...tree.current!.querySelectorAll<HTMLButtonElement>('[role="treeitem"]')].filter(row => !row.disabled)
    const index = rows.indexOf(event.currentTarget)
    const rtl = document.documentElement.dir === 'rtl'
    let target: HTMLButtonElement | undefined
    if (event.key === 'ArrowDown') target = rows[index + 1]
    else if (event.key === 'ArrowUp') target = rows[index - 1]
    else if (event.key === 'Home') target = rows[0]
    else if (event.key === 'End') target = rows.at(-1)
    else if (event.key === (rtl ? 'ArrowLeft' : 'ArrowRight') && node.kind === 'directory') {
      if (!expanded.has(node.path)) onToggle(node.path)
      else if (Number(rows[index + 1]?.getAttribute('aria-level')) > Number(event.currentTarget.getAttribute('aria-level'))) target = rows[index + 1]
    } else if (event.key === (rtl ? 'ArrowRight' : 'ArrowLeft')) {
      if (expanded.has(node.path)) onToggle(node.path)
      else target = rows.slice(0, index).reverse().find(row => Number(row.getAttribute('aria-level')) < Number(event.currentTarget.getAttribute('aria-level')))
    } else return
    event.preventDefault()
    target?.focus()
  }
  const pageStatus = (path: string) => {
    const state = directories[path]
    return <>
      {state?.loading && <span className="files-tree-loading" role="status"><Spinner className="size-3" />{t('session.loading')}</span>}
      {state?.error && <Button variant="ghost" size="xs" className="files-tree-more" onClick={() => onLoad(path)}>{t('workspace.files.loadError')} · {t('session.retry')}</Button>}
      {state?.data?.nextOffset != null && <Button variant="ghost" size="xs" className="files-tree-more" disabled={state.loading} onClick={() => onLoad(path, state.data!.nextOffset!)}>{t('workspace.files.more')}</Button>}
    </>
  }
  const render = (items: FileTreeNode[], depth = 1) => items.map(node => {
    const folder = node.kind === 'directory'
    const open = folder && expanded.has(node.path)
    const operation = node.operation && t('workspace.changes.operation.' + node.operation)
    const staged = node.staged && t('workspace.changes.staged')
    const description = [operation, staged].filter(Boolean).join(' · ')
    const draggable = !folder && node.kind !== 'symlink' && isWorkspaceImagePath(node.file?.path ?? node.path)
    return <li key={node.path} role="none">
      <div className="files-tree-entry">
        <Button variant="ghost" className="files-tree-row" role="treeitem" aria-label={node.name} aria-description={description || undefined} tabIndex={node.path === focusPath ? 0 : -1} onFocus={() => setFocused(node.path)} aria-level={depth} aria-expanded={folder ? open : undefined} aria-selected={!folder && selected === node.path} data-path={node.path} data-current-branch={folder && selected?.startsWith(node.path + '/') || undefined}
          style={{ paddingInlineStart: 8 + (depth - 1) * 14 }} disabled={node.kind === 'symlink'} title={node.kind === 'symlink' ? t('workspace.files.symlink') : node.path}
          draggable={draggable} onDragStart={event => {
            if (!draggable) return
            event.dataTransfer.effectAllowed = 'copy'
            event.dataTransfer.setData(WORKSPACE_IMAGE_DRAG_TYPE, serializeWorkspaceImageDrag({ sessionId, path: node.file?.path ?? node.path, name: node.name }))
          }} onKeyDown={event => keyboard(event, node)} onClick={() => folder ? onToggle(node.path) : onSelect(node)}>
          <HugeiconsIcon icon={open ? ArrowDown01Icon : ArrowRight01Icon} size={11} className={folder ? undefined : 'invisible'} aria-hidden="true" />
          {folder ? <HugeiconsIcon icon={Folder01Icon} size={15} aria-hidden="true" /> : <FileTypeIcon path={node.name} />}
          <span className="files-tree-name"><bdi>{node.name}</bdi></span>
          {folder && !open && selected?.startsWith(node.path + '/') && <span className="files-tree-current-dot" title={t('workspace.fileTree.containsCurrent')} />}
          {operation && <span className="files-tree-operation" data-operation={node.operation} title={operation}>{operation}</span>}
          {staged && <span title={staged}>●</span>}
        </Button>
        {copyPathButton(workspaceAbsolutePath(node.file?.path ?? node.path, cwd), node.name, 'files-tree-copy')}
      </div>
      {open && <ul role="group">{render(node.children, depth + 1)}{fileScope === 'all' && !query && <li role="none">{pageStatus(node.path)}</li>}</ul>}
    </li>
  })
  return <>
    <div className="files-tree-header">
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="xs" className="files-tree-scope" aria-label={t('workspace.fileTree.scope')} />}>
          <span>{scopeLabel(fileScope)}</span><HugeiconsIcon icon={ArrowDown01Icon} size={12} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-max">
          <DropdownMenuRadioGroup value={fileScope} onValueChange={value => onScope(value as FileScope)}>
            {(['all', 'session', ...(git ? ['git' as const] : [])] as const).map(value => <DropdownMenuRadioItem key={value} value={value} closeOnClick><span className="files-scope-option"><span>{scopeLabel(value)}</span><small>{t('workspace.fileTree.description.' + value)}</small></span></DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {cwd && copyPathButton(cwd, t('files.reference.workspace'))}
      {onOpenWorkspace && <Tooltip>
        <TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label={t('workspace.fileTree.openWorkspace')} onClick={onOpenWorkspace} />}><HugeiconsIcon icon={FolderOpenIcon} size={14} /></TooltipTrigger>
        <TooltipContent side="bottom">{t('workspace.fileTree.openWorkspace')}</TooltipContent>
      </Tooltip>}
      <Button variant="ghost" size="icon-xs" aria-label={t('workspace.fileTree.refresh')} disabled={loading} onClick={onRefresh}><HugeiconsIcon icon={RefreshIcon} size={14} /></Button>
    </div>
    <InputGroup data-search-field className="files-tree-search">
      <InputGroupAddon><HugeiconsIcon icon={Search01Icon} size={14} /></InputGroupAddon>
      <InputGroupInput type="search" className="h-full text-xs" value={query} onChange={event => onQuery(event.target.value)} aria-label={t('workspace.fileTree.search')} placeholder={t('workspace.fileTree.search')} />
    </InputGroup>
    {fileScope !== 'all' && <div className="files-tree-filter"><span>{t('workspace.fileTree.filtered')}</span><Button variant="ghost" size="xs" onClick={() => { onQuery(''); onScope('all') }}>{t('workspace.fileTree.viewAll')}</Button></div>}
    <div ref={scroller} className="files-tree-scroll auto-hide-scrollbar" aria-busy={loading}>
      {error && <div className="workspace-pane-notice" role="alert"><span>{t('workspace.files.loadError')}</span><Button variant="ghost" size="xs" onClick={onRefresh}>{t('session.retry')}</Button></div>}
      <ul ref={tree} role="tree" aria-label={scopeLabel(fileScope)}>{render(nodes)}{outsideNodes.length > 0 && <><li role="none" className="files-tree-section">{t('workspace.fileTree.outside')}</li>{render(outsideNodes)}</>}</ul>
      {fileScope === 'all' && !query && pageStatus('')}
      {!nodes.length && !outsideNodes.length && (loading ? <span className="files-tree-loading" role="status"><Spinner className="size-3" />{t('session.loading')}</span> : !error && <p className="files-tree-empty">{t(query ? 'workspace.fileTree.noResults' : fileScope === 'session' ? 'workspace.fileTree.noSessionChanges' : fileScope === 'git' ? 'workspace.fileTree.noGitChanges' : 'workspace.files.empty')}</p>)}
      {truncated && <p className="files-tree-empty">{t('workspace.fileTree.truncated')}</p>}
    </div>
  </>
}
