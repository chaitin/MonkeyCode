import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { File01Icon, RefreshIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import type { SessionFileChange, WorkspaceChanges } from '@monkeyai/protocol'
import { connect } from '@/services/acp'
import { ChangedFileList } from '@/features/sessions/ChangedFiles'
import { displayPath } from '@/features/sessions/tool-presentation'
import { useWorkspacePanel } from './store'

export function ChangesPane({ scope, cwd, files, active, onCountChange }: { scope: WorkspaceScope; cwd: string; files: SessionFileChange[]; active: boolean; onCountChange?: (count: number | null) => void }) {
  const { t } = useTranslation()
  const [data, setData] = useState<WorkspaceChanges | null>(null)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState(false)
  const [source, setSource] = useState<'git' | 'session'>('git')
  useEffect(() => {
    if (!active) return
    let current = true
    setError(false)
    void connect()
      .then(async (agent) => {
        if (!current) return
        const next = await agent.request<WorkspaceChanges>('_monkeyai/workspace/changes', { sessionId: scope.sessionId })
        if (current) setData(next)
      })
      .catch(() => {
        if (current) setError(true)
      })
    return () => {
      current = false
    }
  }, [scope.accountId, scope.sessionId, active, revision])
  const useGit = data?.git && source === 'git'
  useEffect(() => {
    onCountChange?.(data && !error ? (useGit ? data.files.length : files.length) : null)
  }, [data, error, useGit, files.length, onCountChange])
  return (
    <div className="workspace-files">
      <div className="workspace-pane-toolbar">
        <span>{t(useGit ? 'workspace.changes.workingTree' : 'files.sessionChanges')}</span>
        <Button variant="ghost" size="icon-xs" aria-label={t('files.refresh')} title={t('files.refresh')} onClick={() => setRevision((value) => value + 1)}>
          <HugeiconsIcon icon={RefreshIcon} size={14} />
        </Button>
      </div>
      {data?.git && (
        <div className="file-panel-modes" role="group" aria-label={t('workspace.changes.source')}>
          <Button variant="ghost" size="xs" aria-pressed={source === 'git'} onClick={() => setSource('git')}>
            {t('workspace.changes.workingTree')}
          </Button>
          <Button variant="ghost" size="xs" aria-pressed={source === 'session'} onClick={() => setSource('session')}>
            {t('workspace.changes.session')}
          </Button>
        </div>
      )}
      <div className="workspace-pane-scroll">
        {error && (
          <p role="alert" className="workspace-tree-notice">
            {t('workspace.changes.error')}
          </p>
        )}
        {!data && !error ? (
          <div className="file-panel-empty">
            <Spinner className="size-4" />
          </div>
        ) : useGit ? (
          data.files.length ? (
            <ul className="changed-file-list">
              {data.files.map((file) => {
                const path = displayPath(file.path, cwd).replaceAll('\\', '/'),
                  index = path.lastIndexOf('/')
                return (
                  <li key={file.path}>
                    <Button
                      variant="ghost"
                      className="changed-file-row h-auto justify-start"
                      title={file.path}
                      onClick={() => useWorkspacePanel.getState().selectFile(scope, { source: 'git', path: file.path, mode: 'changes' })}
                    >
                      <HugeiconsIcon icon={File01Icon} size={14} />
                      <span className="changed-file-name">
                        <span>{path.slice(index + 1)}</span>
                        {index >= 0 && <small>{path.slice(0, index)}</small>}
                      </span>
                      <span className="changed-file-operation" data-operation={file.operation}>
                        {t('workspace.changes.operation.' + file.operation)}
                      </span>
                      {file.staged && (
                        <span className="workspace-staged" title={t('workspace.changes.staged')}>
                          ●
                        </span>
                      )}
                    </Button>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="file-panel-empty">{t('workspace.changes.clean')}</p>
          )
        ) : files.length ? (
          <ChangedFileList files={files} cwd={cwd} />
        ) : (
          <p className="file-panel-empty">{t('files.empty')}</p>
        )}
      </div>
    </div>
  )
}
