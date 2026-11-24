/**
 * [INPUT]: 依赖 ACP 差异、设备文件引用、文件服务与原生预览组件。Markdown 配图跟随最近一次成功读取。
 * [OUTPUT]: 按来源切换本机/鉴权远程视频、文档、源码与差异；已读取的本机 HTML 预览转到可批注浏览器并保留源码来源；其他文件预览不变。
 * [POS]: workspace 统一文件读取器；按引用的来源会话读取，源码支持行号定位；嵌入目录工作区时模式位于路径行，差异按需加载并交给 FileChanges；文件区不展示工具执行卡片。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionFilePreview, WorkspaceDiff } from '@monkeyai/protocol'
import { browserUrl, type WorkspaceScope } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { host, windowTarget } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { FileChanges } from './FileChanges'
import { htmlRequiresServer, isVideoPreviewPath, scrollableHtmlPreview } from '@/shared/file-preview'
import { HtmlPreview } from './HtmlPreview'
import { MarkdownPreview } from './MarkdownPreview'
import { FileSource } from './FileSource'
import { OfficePreview } from './OfficePreview'
import { VideoFilePreview } from './VideoFilePreview'
import { useWorkspacePanel, type FileSelection, type FileMode } from './store'
import { WorkspaceToolbar, WorkspaceViewModes } from './WorkspaceToolbar'
import { parentDirectory, workspaceAbsolutePath, workspaceRelativePath } from './workspace-path'
import './file-panel.css'

const OFFICE = /\.(docx|pptx|xlsx|pdf)$/i

// 只记滚动坐标；关闭页签后可随文件对象回收，不保持后台预览实例。
const readingOffsets = new WeakMap<FileSelection, { top: number; left: number }>()

export function FileViewer({ scope, file, cwd, active, hideToolbar = false, embedded = false, changeFile }: { scope: WorkspaceScope; file: FileSelection; cwd: string; active: boolean; hideToolbar?: boolean; embedded?: boolean; changeFile?: FileSelection }) {
  const { t } = useTranslation()
  const sourceScope = useMemo(() => file.origin ? { ...scope, sessionId: file.origin.sessionId } : scope, [scope, file.origin])
  cwd = file.origin?.cwd ?? cwd
  const fileKey = JSON.stringify([sourceScope.accountId, sourceScope.sessionId, file.path, file.fileRef, file.source, file.toolCallId, file.messageId])
  const [loaded, setLoaded] = useState<{ fileKey: string; revision: number; preview: SessionFilePreview | null }>({ fileKey: '', revision: -1, preview: null })
  const data = loaded.fileKey === fileKey ? loaded.preview : null
  const htmlContent = useMemo(() => data?.kind === 'html' ? scrollableHtmlPreview(data.content ?? '') : '', [data])
  const [diff, setDiff] = useState<WorkspaceDiff | null>(null)
  const [error, setError] = useState(false)
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const remote = windowTarget()?.transport === 'relay'
  const currentVersion = loaded.fileKey === fileKey && loaded.revision === revision
  const changeMode = (mode: FileMode) => useWorkspacePanel.getState().fileMode(scope, mode)
  useEffect(() => {
    if (!active || currentVersion) return
    let current = true
    setLoading(true)
    setError(false)
    void connect()
      .then(async (agent) => {
        if (!current) return
        const request = { sessionId: sourceScope.sessionId, path: file.path, fileRef: file.fileRef }
        const result = await clientFiles.preview(agent, request, file.source === 'session' ? { toolCallId: file.toolCallId, messageId: file.messageId } : undefined)
          .catch(error => { if (file.source === 'git') return { path: file.path, kind: 'unavailable' as const, reason: 'not_file' as const }; throw error })
        if (current) setLoaded({ fileKey, revision, preview: result })
      })
      .catch(() => {
        if (current) setError(true)
      })
      .finally(() => { if (current) setLoading(false) })
    return () => {
      current = false
    }
  }, [sourceScope.accountId, sourceScope.sessionId, file.path, file.fileRef, file.source, file.toolCallId, file.messageId, active, revision])
  const reference = changeFile ?? (file.source !== 'workspace' ? file : undefined)
  const recorded = reference === file && file.source === 'session' ? data : null
  const [changeData, setChangeData] = useState<SessionFilePreview | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [diffError, setDiffError] = useState(false)
  const diffLoaded = useRef('')
  const diffKey = JSON.stringify([sourceScope, reference, revision])
  useEffect(() => {
    if (!active || file.mode !== 'changes' || !reference || recorded || diffLoaded.current === diffKey) return
    let current = true
    setDiffLoading(true)
    setDiffError(false)
    setDiff(null)
    setChangeData(null)
    void connect().then(async agent => {
      if (!current) return
      const request = { sessionId: reference.origin?.sessionId ?? sourceScope.sessionId, path: reference.path, fileRef: reference.fileRef }
      if (reference.source === 'git') {
        const result = await agent.request<WorkspaceDiff>('_monkeyai/workspace/diff', request)
        if (current) setDiff(result)
      } else {
        const result = await clientFiles.preview(agent, request, { toolCallId: reference.toolCallId, messageId: reference.messageId })
        if (current) setChangeData(result)
      }
      if (current) diffLoaded.current = diffKey
    }).catch(() => { if (current) setDiffError(true) }).finally(() => { if (current) setDiffLoading(false) })
    return () => { current = false }
  }, [active, file.mode, diffKey, recorded])
  const isOffice = OFFICE.test(file.path)
  const hasVideoPreview = isVideoPreviewPath(file.path) && data && !(data.kind === 'unavailable' && (data.reason === 'missing' || data.reason === 'not_file'))
  const hasPreview = data && (['html', 'markdown', 'image'].includes(data.kind) || isOffice || hasVideoPreview)
  const hasChanges = Boolean(reference || data?.tool)
  const modes: FileMode[] = [
    ...(hasPreview ? ['preview' as const] : []),
    ...(data?.content !== undefined ? ['content' as const] : []),
    ...(hasChanges ? ['changes' as const] : []),
  ]
  const mode = modes.includes(file.mode) ? file.mode : hasVideoPreview ? 'preview' : modes[0]
  let htmlBrowserUrl: string | undefined
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!embedded || !active || !data || !body.current) return
    const scroller = body.current.querySelector<HTMLElement>('.file-source-scroll, .file-diff-scroll') ?? body.current
    const saved = readingOffsets.get(file)
    if (saved) { scroller.scrollTop = saved.top; scroller.scrollLeft = saved.left }
    const remember = () => readingOffsets.set(file, { top: scroller.scrollTop, left: scroller.scrollLeft })
    scroller.addEventListener('scroll', remember, { passive: true })
    return () => scroller.removeEventListener('scroll', remember)
  }, [embedded, active, data, file, mode, diff, changeData])
  if (file.mode === 'preview' && data?.kind === 'html' && /\.html?$/i.test(data.path) && currentVersion && !remote && host.kind === 'electron' && host.platform !== 'ohos' && host.browser) {
    try {
      const url = browserUrl(workspaceAbsolutePath(data.path, cwd))
      if (url.startsWith('file:')) htmlBrowserUrl = url
    } catch { /* 非本机地址继续走原文件预览，不猜测网址或扩大读取权限。 */ }
  }
  useEffect(() => {
    if (!active || loading || error || !htmlBrowserUrl) return
    const workspace = useWorkspacePanel.getState()
    if (workspace.views[scope.accountId + ':' + scope.sessionId]?.files !== file) return
    workspace.previewHtml(scope, { ...file, origin: file.origin ?? { sessionId: sourceScope.sessionId, cwd } }, htmlBrowserUrl)
  }, [active, loading, error, htmlBrowserUrl, scope.accountId, scope.sessionId, file, sourceScope.sessionId, cwd])
  const relative = workspaceRelativePath(file.path, cwd)
  const back = () => relative !== null
    ? useWorkspacePanel.getState().openDirectory(scope, parentDirectory(relative), file.origin)
    : useWorkspacePanel.getState().fileList(scope)
  const download = async () => {
    if (saving) return
    setSaving(true)
    try { const agent = await connect(); await clientFiles.save(agent, { sessionId: sourceScope.sessionId, path: file.path, fileRef: file.fileRef }) }
    catch (error) { notifyError(error) }
    finally { setSaving(false) }
  }
  const modeControl = modes.length > 1 ? <WorkspaceViewModes value={mode} options={modes.map(value => ({ value, label: t(value === 'changes' ? 'workspace.fileTree.diff' : 'files.' + value) }))} label={t('files.viewMode')} onChange={value => changeMode(value as FileMode)} /> : null
  return (
    <div className="workspace-file-view">
      {!hideToolbar && <WorkspaceToolbar compact={embedded} cwd={cwd} path={file.path} copyPath={currentVersion ? data?.path ?? file.path : file.path} currentLabel={file.label} onNavigate={path => useWorkspacePanel.getState().openDirectory(scope, path, file.origin)}
        onBack={embedded ? undefined : back} backLabel={t(file.source === 'workspace' ? 'workspace.files.backToDirectory' : 'workspace.changes.backToList')}
        onRefresh={() => setRevision(value => value + 1)} loading={loading} revealPath={remote ? undefined : data?.path ?? file.path} onDownload={remote ? () => void download() : undefined} downloading={saving} actions={embedded ? modeControl : undefined} />}
      {!embedded && modeControl}
      {error && data && <p className="file-panel-notice" role="alert">{t('workspace.files.refreshError')}</p>}
      {error && !data ? (
        <div className="file-panel-empty" role="alert">
          <p>{t('files.loadError')}</p>
          <Button variant="outline" size="sm" onClick={() => setRevision((value) => value + 1)}>
            {t('session.retry')}
          </Button>
        </div>
      ) : !data ? (
        <div className="file-panel-empty" role="status">
          <Spinner className="size-4" />
          {t('session.loading')}
        </div>
      ) : (
        <div ref={body} className={'file-panel-body' + (mode === 'preview' && (data.kind === 'html' || data.kind === 'markdown' || isOffice) ? ' file-panel-page' : mode === 'preview' && hasVideoPreview ? ' file-panel-video' : mode === 'content' || mode === 'changes' ? ' file-panel-code' : '')} aria-busy={loading}>
          {mode !== 'changes' && data.kind === 'unavailable' && !isOffice && !hasVideoPreview && <p className="file-panel-notice">{t('files.unavailable.' + data.reason)}</p>}
          {mode === 'changes' && reference && !recorded && (diffLoading || diffLoaded.current !== diffKey) && !diffError ? (
            <div className="file-panel-empty" role="status"><Spinner className="size-4" />{t('session.loading')}</div>
          ) : mode === 'changes' && diffError ? (
            <div className="file-panel-empty" role="alert"><p>{t('files.loadError')}</p><Button variant="outline" size="sm" onClick={() => setRevision(value => value + 1)}>{t('session.retry')}</Button></div>
          ) : mode === 'changes' ? (
            <FileChanges diff={diff} content={data.content} tool={recorded?.tool ?? changeData?.tool ?? data.tool} path={file.path} cwd={cwd} />
          ) : mode === 'content' ? (
            <FileSource content={data.content ?? ''} position={file.position} path={file.path} selectionPath={active && !error && currentVersion && sourceScope.sessionId === scope.sessionId && relative && !relative.startsWith('@temporary/') ? relative : undefined} />
          ) : mode === 'preview' && hasVideoPreview && currentVersion ? (
            <VideoFilePreview key={JSON.stringify([fileKey, revision])} scope={sourceScope} path={file.path} fileRef={file.fileRef} active={active} />
          ) : mode === 'preview' && data.kind === 'image' ? (
            <img className="file-panel-image" src={data.imageUrl} alt={file.path.split(/[\\/]/).at(-1) ?? ''} />
          ) : mode === 'preview' && data.kind === 'markdown' ? (
            <MarkdownPreview scope={sourceScope} path={remote ? data.path : relative ?? file.path} content={data.content ?? ''} active={active} revision={loaded.revision} />
          ) : mode === 'preview' && isOffice && active ? (
            <OfficePreview scope={sourceScope} path={file.path} fileRef={file.fileRef} />
          ) : mode === 'preview' && htmlBrowserUrl ? (
            <div className="file-panel-empty" role="status"><Spinner className="size-4" />{t('session.loading')}</div>
          ) : mode === 'preview' && data.kind === 'html' && !remote && htmlRequiresServer(data.content ?? '') ? (
            <div className="file-panel-empty">
              <p>{t('workspace.files.needsServer')}</p>
              <Button variant="outline" size="sm" onClick={() => useWorkspacePanel.getState().show(scope, 'terminal')}>
                {t('workspace.tabs.terminal')}
              </Button>
            </div>
          ) : mode === 'preview' && data.kind === 'html' && active ? (
            <HtmlPreview scope={sourceScope} path={remote ? data.path : file.path} content={htmlContent} />
          ) : null}
        </div>
      )}
    </div>
  )
}
