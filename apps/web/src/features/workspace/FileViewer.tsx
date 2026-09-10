import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon, FolderOpenIcon } from '@hugeicons/core-free-icons'
import type { SessionFilePreview, WorkspaceDiff } from '@monkeyai/protocol'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Markdown } from '@/shared/markdown/Markdown'
import { host } from '@/services/host'
import { connect } from '@/services/acp'
import { ToolDetails } from '@/features/sessions/ToolDetails'
import { displayPath } from '@/features/sessions/tool-presentation'
import { htmlPreviewDocument, htmlRequiresServer } from '@/features/sessions/file-preview'
import { useWorkspacePanel, type FileSelection, type FileMode } from './store'
import '../sessions/file-panel.css'

export function FileViewer({ scope, file, cwd, active }: { scope: WorkspaceScope; file: FileSelection; cwd: string; active: boolean }) {
  const { t } = useTranslation()
  const [data, setData] = useState<SessionFilePreview | null>(null)
  const [diff, setDiff] = useState<WorkspaceDiff | null>(null)
  const [error, setError] = useState(false)
  const [revision, setRevision] = useState(0)
  const changeMode = (mode: FileMode) => useWorkspacePanel.getState().fileMode(scope, mode)
  useEffect(() => {
    if (!active) return
    let current = true
    setData(null)
    setDiff(null)
    setError(false)
    void connect()
      .then(async (agent) => {
        if (!current) return
        const request = { sessionId: scope.sessionId, path: file.path }
        if (file.source === 'git') {
          const [result, contents] = await Promise.all([
            agent.request<WorkspaceDiff>('_monkeyai/workspace/diff', request),
            agent.request<SessionFilePreview>('_monkeyai/workspace/read', request).catch(() => ({ path: file.path, kind: 'unavailable' as const, reason: 'not_file' as const })),
          ])
          if (current) {
            setDiff(result)
            setData(contents)
          }
        } else {
          const result = await agent.request<SessionFilePreview>(file.source === 'session' ? '_monkeyai/session/files/preview' : '_monkeyai/workspace/read', {
            ...request,
            ...(file.source === 'session' ? { toolCallId: file.toolCallId, messageId: file.messageId } : {}),
          })
          if (current) setData(result)
        }
      })
      .catch(() => {
        if (current) setError(true)
      })
    return () => {
      current = false
    }
  }, [scope.accountId, scope.sessionId, file.path, file.source, file.toolCallId, file.messageId, active, revision])
  const hasPreview = data && ['html', 'markdown', 'image'].includes(data.kind)
  const modes: FileMode[] = [
    ...(hasPreview ? ['preview' as const] : []),
    ...(data?.content !== undefined ? ['content' as const] : []),
    ...(data?.tool || diff ? ['changes' as const] : []),
  ]
  const mode = modes.includes(file.mode) ? file.mode : modes[0]
  return (
    <div className="workspace-file-view">
      <div className="file-panel-location">
        <Button variant="ghost" size="icon-xs" aria-label={t('files.back')} onClick={() => useWorkspacePanel.getState().fileList(scope)}>
          <HugeiconsIcon icon={ArrowLeft01Icon} size={14} />
        </Button>
        <span title={file.path}>{displayPath(file.path, cwd)}</span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('files.reveal')}
          title={t('files.reveal')}
          onClick={() => void host.revealInFolder(file.path).catch(() => setError(true))}
        >
          <HugeiconsIcon icon={FolderOpenIcon} size={14} />
        </Button>
      </div>
      {data && (
        <div className="file-panel-modes" role="group" aria-label={t('files.viewMode')}>
          {modes.map((item) => (
            <Button key={item} variant="ghost" size="xs" aria-pressed={mode === item} onClick={() => changeMode(item)}>
              {t('files.' + item)}
            </Button>
          ))}
          <Button variant="ghost" size="xs" className="file-panel-refresh" onClick={() => setRevision((value) => value + 1)}>
            {t('files.refresh')}
          </Button>
        </div>
      )}
      {error ? (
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
        <div className={'file-panel-body' + (mode === 'preview' && data.kind === 'html' ? ' file-panel-page' : '')}>
          {data.kind === 'unavailable' && <p className="file-panel-notice">{t('files.unavailable.' + data.reason)}</p>}
          {mode === 'changes' && diff ? (
            <GitDiff diff={diff} content={data.content} />
          ) : mode === 'changes' && data.tool ? (
            <ToolDetails call={data.tool} cwd={cwd} />
          ) : mode === 'content' ? (
            <pre className="file-panel-source">{data.content}</pre>
          ) : mode === 'preview' && data.kind === 'image' ? (
            <img className="file-panel-image" src={data.imageUrl} alt={file.path.split(/[\\/]/).at(-1) ?? ''} />
          ) : mode === 'preview' && data.kind === 'markdown' ? (
            <Markdown text={data.content ?? ''} />
          ) : mode === 'preview' && data.kind === 'html' && htmlRequiresServer(data.content ?? '') ? (
            <div className="file-panel-empty">
              <p>{t('workspace.files.needsServer')}</p>
              <Button variant="outline" size="sm" onClick={() => useWorkspacePanel.getState().show(scope, 'terminal')}>
                {t('workspace.tabs.terminal')}
              </Button>
            </div>
          ) : mode === 'preview' && data.kind === 'html' && active ? (
            <iframe title={file.path.split(/[\\/]/).at(-1)} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={htmlPreviewDocument(data.content ?? '')} />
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
      <pre>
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
