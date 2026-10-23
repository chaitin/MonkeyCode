/**
 * [INPUT]: 依赖ACP 目录分页查询、workspace/store 与共享图片拖动协议。
 * [OUTPUT]: 展示来源会话的目录，保留来源与滚动位置，视频文件默认打开预览。
 * [POS]: workspace 文件入口；选中文件交给 store，内容由 FileViewer 展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, File01Icon, Folder01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import type { WorkspaceDirectory } from '@monkeyai/protocol'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import type { FileOrigin } from '@/shared/workspace-reference'
import { connect } from '@/services/acp'
import { isVideoPreviewPath } from '@/shared/file-preview'
import { useWorkspacePanel } from './store'
import { WorkspaceToolbar } from './WorkspaceToolbar'
import { parentDirectory } from './workspace-path'
import { isWorkspaceImagePath, serializeWorkspaceImageDrag, WORKSPACE_IMAGE_DRAG_TYPE } from '@/shared/workspace-image-drag'

export function FilesPane({ scope, cwd, active, directory = '', origin }: { scope: WorkspaceScope; cwd: string; active: boolean; directory?: string; origin?: FileOrigin }) {
  const { t } = useTranslation()
  const sessionId = origin?.sessionId ?? scope.sessionId
  cwd = origin?.cwd ?? cwd
  const locationKey = JSON.stringify([scope.accountId, sessionId, directory])
  const [cache, setCache] = useState<Record<string, WorkspaceDirectory>>({})
  const cacheRef = useRef(cache)
  const [loadingKey, setLoadingKey] = useState<string | null>(null)
  const [errorKey, setErrorKey] = useState<string | null>(null)
  const request = useRef(0)
  const scroll = useRef<HTMLDivElement>(null)
  const positions = useRef(new Map<string, number>())
  const data = cache[locationKey]
  const loading = loadingKey === locationKey
  const error = errorKey === locationKey
  const navigate = (path: string) => useWorkspacePanel.getState().openDirectory(scope, path, origin)

  const load = async (offset = 0) => {
    const id = ++request.current
    setLoadingKey(locationKey)
    setErrorKey(null)
    try {
      const agent = await connect()
      if (id !== request.current) return
      const next = await agent.request<WorkspaceDirectory>('_monkeyai/workspace/list', { sessionId, path: directory, offset })
      if (id !== request.current) return
      const previous = cacheRef.current[locationKey]
      const listing = offset && previous ? { ...next, entries: [...previous.entries, ...next.entries] } : next
      cacheRef.current = { ...cacheRef.current, [locationKey]: listing }
      setCache(cacheRef.current)
    } catch {
      if (id === request.current) setErrorKey(locationKey)
    } finally {
      if (id === request.current) setLoadingKey(null)
    }
  }

  useEffect(() => {
    setLoadingKey(null)
    if (active && !cacheRef.current[locationKey]) void load()
    return () => { request.current++ }
  }, [locationKey, active])
  useLayoutEffect(() => {
    if (active && scroll.current) scroll.current.scrollTop = positions.current.get(locationKey) ?? 0
  }, [locationKey, active, Boolean(data)])

  return <div className="workspace-files">
    <WorkspaceToolbar cwd={cwd} path={directory} onNavigate={navigate}
      onBack={() => navigate(parentDirectory(directory))} backDisabled={!directory} backLabel={t('workspace.files.up')}
      onRefresh={() => void load()} loading={loading} revealPath={directory} />
    <div ref={scroll} className="workspace-pane-scroll" onScroll={event => { if (active) positions.current.set(locationKey, event.currentTarget.scrollTop) }} aria-busy={loading}>
      {error && <div className="workspace-pane-notice" role="alert"><span>{t('workspace.files.loadError')}</span><Button variant="ghost" size="xs" onClick={() => void load()}>{t('session.retry')}</Button></div>}
      {data && <ul className="workspace-directory-list" aria-label={t('workspace.files.location')}>
        {data.entries.map(entry => {
          const folder = entry.kind === 'directory'
          // Use relative paths for navigation, even if the runtime resolves the cwd through a symlink.
          const path = directory ? `${directory}/${entry.name}` : entry.name
          const draggableImage = !folder && entry.kind !== 'symlink' && isWorkspaceImagePath(path)
          return <li key={entry.path}>
            <Button variant="ghost" className="workspace-file-entry" data-kind={entry.kind}
              disabled={entry.kind === 'symlink'} title={entry.kind === 'symlink' ? t('workspace.files.symlink') : entry.path}
              draggable={draggableImage}
              onDragStart={event => {
                if (!draggableImage) return
                event.dataTransfer.effectAllowed = 'copy'
                event.dataTransfer.setData(WORKSPACE_IMAGE_DRAG_TYPE, serializeWorkspaceImageDrag({ sessionId, path, name: entry.name }))
              }}
              onClick={() => folder ? navigate(path) : useWorkspacePanel.getState().selectFile(scope, { source: 'workspace', path, origin, mode: isVideoPreviewPath(path) || /\.(html?|md|markdown|svg|png|jpe?g|gif|webp)$/i.test(path) ? 'preview' : 'content' })}>
              <HugeiconsIcon icon={folder ? Folder01Icon : File01Icon} size={16} />
              <span>{entry.name}</span>
              {folder && <HugeiconsIcon icon={ArrowRight01Icon} size={12} className="workspace-directory-chevron" aria-hidden="true" />}
            </Button>
          </li>
        })}
      </ul>}
      {loading && !data && <div className="file-panel-empty" role="status"><Spinner className="size-4" />{t('session.loading')}</div>}
      {data && !data.entries.length && !loading && !error && <p className="file-panel-empty">{t('workspace.files.empty')}</p>}
      {data?.nextOffset != null && <Button variant="ghost" size="sm" className="workspace-load-more" disabled={loading} onClick={() => void load(data.nextOffset!)}>{loading ? <Spinner className="size-3" /> : null}{t('workspace.files.more')}</Button>}
    </div>
  </div>
}
