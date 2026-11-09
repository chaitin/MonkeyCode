/**
 * [INPUT]: 依赖 ACP 差异、设备文件引用、文件服务与原生预览组件。
 * [OUTPUT]: 按来源切换本机/鉴权远程视频、文档、源码与差异，工具来源仅展示完整调用记录，不附技术详情入口；视频独占可用预览区，已有画布导航的PPTX可隐藏重复工具栏。
 * [POS]: workspace 文件查看入口；按引用的来源会话读取，源码支持行号定位。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionFilePreview, WorkspaceDiff } from '@monkeyai/protocol'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { connect } from '@/services/acp'
import { clientFiles } from '@/services/acp/files'
import { windowTarget } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { ToolDetails } from '@/entities/tool-call/ToolDetails'
import { htmlRequiresServer, isVideoPreviewPath, scrollableHtmlPreview } from '@/shared/file-preview'
import { HtmlPreview } from './HtmlPreview'
import { MarkdownPreview } from './MarkdownPreview'
import { FileSource } from './FileSource'
import { OfficePreview } from './OfficePreview'
import { VideoFilePreview } from './VideoFilePreview'
import { useWorkspacePanel, type FileSelection, type FileMode } from './store'
import { WorkspaceToolbar, WorkspaceViewModes } from './WorkspaceToolbar'
import { parentDirectory, workspaceRelativePath } from './workspace-path'
import './file-panel.css'

const OFFICE = /\.(docx|pptx|xlsx|pdf)$/i

export function FileViewer({ scope, file, cwd, active, hideToolbar = false }: { scope: WorkspaceScope; file: FileSelection; cwd: string; active: boolean; hideToolbar?: boolean }) {
  const { t } = useTranslation()
  const sourceScope = useMemo(() => file.origin ? { ...scope, sessionId: file.origin.sessionId } : scope, [scope, file.origin])
  cwd = file.origin?.cwd ?? cwd
  const [data, setData] = useState<SessionFilePreview | null>(null)
  const htmlContent = useMemo(() => data?.kind === 'html' ? scrollableHtmlPreview(data.content ?? '') : '', [data])
  const [diff, setDiff] = useState<WorkspaceDiff | null>(null)
  const [error, setError] = useState(false)
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const remote = windowTarget()?.transport === 'relay'
  const loaded = useRef('')
  const requestKey = JSON.stringify([sourceScope.accountId, sourceScope.sessionId, file.path, file.fileRef, file.source, file.toolCallId, file.messageId, revision])
  const changeMode = (mode: FileMode) => useWorkspacePanel.getState().fileMode(scope, mode, file.source === 'workspace' ? 'files' : 'changes')
  useEffect(() => {
    if (!active || loaded.current === requestKey) return
    let current = true
    setLoading(true)
    setError(false)
    void connect()
      .then(async (agent) => {
        if (!current) return
        const request = { sessionId: sourceScope.sessionId, path: file.path, fileRef: file.fileRef }
        if (file.source === 'git') {
          const [result, contents] = await Promise.all([
            agent.request<WorkspaceDiff>('_monkeyai/workspace/diff', request),
            clientFiles.preview(agent, request).catch(() => ({ path: file.path, kind: 'unavailable' as const, reason: 'not_file' as const })),
          ])
          if (current) {
            loaded.current = requestKey
            setDiff(result)
            setData(contents)
          }
        } else {
          const result = await clientFiles.preview(agent, request, file.source === 'session' ? { toolCallId: file.toolCallId, messageId: file.messageId } : undefined)
          if (current) { loaded.current = requestKey; setData(result) }
        }
      })
      .catch(() => {
        if (current) setError(true)
      })
      .finally(() => { if (current) setLoading(false) })
    return () => {
      current = false
    }
  }, [sourceScope.accountId, sourceScope.sessionId, file.path, file.fileRef, file.source, file.toolCallId, file.messageId, active, revision])
  const isOffice = OFFICE.test(file.path)
  const hasVideoPreview = isVideoPreviewPath(file.path) && data && !(data.kind === 'unavailable' && (data.reason === 'missing' || data.reason === 'not_file'))
  const hasPreview = data && (['html', 'markdown', 'image'].includes(data.kind) || isOffice || hasVideoPreview)
  const hasChanges = Boolean(data?.tool || diff)
  const modes: FileMode[] = [
    ...(hasChanges && file.source !== 'workspace' ? ['changes' as const] : []),
    ...(hasPreview ? ['preview' as const] : []),
    ...(data?.content !== undefined ? ['content' as const] : []),
    ...(hasChanges && file.source === 'workspace' ? ['changes' as const] : []),
  ]
  const mode = modes.includes(file.mode) ? file.mode : hasVideoPreview ? 'preview' : modes[0]
  const relative = workspaceRelativePath(file.path, cwd)
  const back = () => file.source === 'workspace' && relative !== null
    ? useWorkspacePanel.getState().openDirectory(scope, parentDirectory(relative), file.origin)
    : useWorkspacePanel.getState().fileList(scope, file.source === 'workspace' ? 'files' : 'changes')
  const download = async () => {
    if (saving) return
    setSaving(true)
    try { const agent = await connect(); await clientFiles.save(agent, { sessionId: sourceScope.sessionId, path: file.path, fileRef: file.fileRef }) }
    catch (error) { notifyError(error) }
    finally { setSaving(false) }
  }
  return (
    <div className="workspace-file-view">
      {!hideToolbar && <WorkspaceToolbar cwd={cwd} path={file.path} currentLabel={file.label} onNavigate={path => useWorkspacePanel.getState().openDirectory(scope, path, file.origin)}
        onBack={back} backLabel={t(file.source === 'workspace' ? 'workspace.files.backToDirectory' : 'workspace.changes.backToList')}
        onRefresh={() => setRevision(value => value + 1)} loading={loading} revealPath={remote ? undefined : data?.path ?? file.path} onDownload={remote ? () => void download() : undefined} downloading={saving} />}
      {modes.length > 1 && <WorkspaceViewModes value={mode} options={modes.map(value => ({ value, label: t('files.' + value) }))} label={t('files.viewMode')} onChange={value => changeMode(value as FileMode)} />}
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
        <div className={'file-panel-body' + (mode === 'preview' && (data.kind === 'html' || data.kind === 'markdown' || isOffice) ? ' file-panel-page' : mode === 'preview' && hasVideoPreview ? ' file-panel-video' : '')} aria-busy={loading}>
          {data.kind === 'unavailable' && !isOffice && !hasVideoPreview && <p className="file-panel-notice">{t('files.unavailable.' + data.reason)}</p>}
          {mode === 'changes' && diff ? (
            <GitDiff diff={diff} content={data.content} />
          ) : mode === 'changes' && data.tool ? (
            <ToolDetails call={data.tool} cwd={cwd} sessionId={sourceScope.sessionId} recordOnly />
          ) : mode === 'content' ? (
            <FileSource content={data.content ?? ''} position={file.position} />
          ) : mode === 'preview' && hasVideoPreview && loaded.current === requestKey ? (
            <VideoFilePreview key={requestKey} scope={sourceScope} path={file.path} fileRef={file.fileRef} active={active} />
          ) : mode === 'preview' && data.kind === 'image' ? (
            <img className="file-panel-image" src={data.imageUrl} alt={file.path.split(/[\\/]/).at(-1) ?? ''} />
          ) : mode === 'preview' && data.kind === 'markdown' ? (
            <MarkdownPreview scope={sourceScope} path={remote ? data.path : file.path} content={data.content ?? ''} active={active} />
          ) : mode === 'preview' && isOffice && active ? (
            <OfficePreview scope={sourceScope} path={file.path} fileRef={file.fileRef} />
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

function GitDiff({ diff, content }: { diff: WorkspaceDiff; content?: string }) {
  const { t } = useTranslation()
  const [all, setAll] = useState(false)
  const text = diff.untracked ? (content ?? '') : diff.diff
  const lines = text.split('\n')
  const shown = all ? lines : lines.slice(0, 1000)
  return (
    <div className="workspace-diff">
      {diff.untracked && <p className="file-panel-caption">{t('workspace.changes.newFile')}</p>}
      <pre className="select-text">
        {shown.map((line, index) => (
          <span
            key={index}
            data-diff={
              diff.untracked || (line.startsWith('+') && !line.startsWith('+++'))
                ? 'add'
                : line.startsWith('-') && !line.startsWith('---')
                  ? 'remove'
                  : line.startsWith('@@')
                    ? 'hunk'
                    : undefined
            }
          >
            {line || ' '}
            {'\n'}
          </span>
        ))}
      </pre>
      {!text && <p className="file-panel-empty">{t('workspace.changes.noText')}</p>}
      {shown.length < lines.length && (
        <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
          {t('tools.showAll')}
        </Button>
      )}
      {diff.truncated && <p className="file-panel-notice">{t('workspace.changes.truncated')}</p>}
    </div>
  )
}
