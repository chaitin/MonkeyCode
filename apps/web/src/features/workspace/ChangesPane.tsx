/**
 * [INPUT]: 依赖ACP 工作区改动查询、调用方的会话文件列表与 workspace/store。
 * [OUTPUT]: 工具栏内切换项目与对话改动，非 Git 目录直接列文件；数量同步到导航角标，保留文件身份并打开差异。
 * [POS]: workspace 改动列表；文件内容由 FileViewer 读取和展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, File01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import type { SessionFileChange, WorkspaceChanges } from '@monkeyai/protocol'
import { connect } from '@/services/acp'
import { ChangedFileList } from '@/entities/session-file/ChangedFileList'
import { displayPath } from '@/entities/tool-call/presentation'
import { useWorkspacePanel, type ChangesSource } from './store'
import { WorkspaceToolbar } from './WorkspaceToolbar'

export function ChangesPane({ scope, cwd, files, active, source = 'git', onCountChange }: { scope: WorkspaceScope; cwd: string; files: SessionFileChange[]; active: boolean; source?: ChangesSource; onCountChange?: (count: number | null) => void }) {
  const { t } = useTranslation()
  const [data, setData] = useState<WorkspaceChanges | null>(null)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(false)
  const loaded = useRef('')
  const scroll = useRef<HTMLDivElement>(null)
  const positions = useRef<Partial<Record<ChangesSource, number>>>({})
  const requestKey = JSON.stringify([scope.accountId, scope.sessionId, revision])
  useEffect(() => {
    if (!active || loaded.current === requestKey) return
    let current = true
    setLoading(true)
    setError(false)
    void connect()
      .then(async (agent) => {
        if (!current) return
        const next = await agent.request<WorkspaceChanges>('_monkeyai/workspace/changes', { sessionId: scope.sessionId })
        if (current) { loaded.current = requestKey; setData(next) }
      })
      .catch(() => {
        if (current) setError(true)
      })
      .finally(() => { if (current) setLoading(false) })
    return () => {
      current = false
    }
  }, [scope.accountId, scope.sessionId, active, revision])
  const useGit = data?.git && source === 'git'
  const effectiveSource = data?.git === false ? 'session' : source
  useLayoutEffect(() => {
    if (active && scroll.current) scroll.current.scrollTop = positions.current[effectiveSource] ?? 0
  }, [active, effectiveSource, Boolean(data)])
  useEffect(() => {
    const count = effectiveSource === 'session' ? files.length : data && !error ? data.files.length : null
    useWorkspacePanel.getState().setChangeCount(scope, count)
    onCountChange?.(count)
  }, [data, error, effectiveSource, files.length, onCountChange, scope.accountId, scope.sessionId])
  return (
    <div className="workspace-files">
      <WorkspaceToolbar cwd={cwd} current={false} onNavigate={path => useWorkspacePanel.getState().openDirectory(scope, path)}
        onRefresh={() => setRevision(value => value + 1)} loading={loading} revealPath=""
        actions={data?.git === true && <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="xs" className="workspace-toolbar-action workspace-changes-scope" aria-label={t('workspace.changes.source')} title={t(effectiveSource === 'git' ? 'workspace.changes.workingTree' : 'workspace.changes.session')} />}>
            {t(effectiveSource === 'git' ? 'workspace.changes.allChanges' : 'workspace.changes.conversationChanges')}
            <HugeiconsIcon icon={ArrowDown01Icon} size={12} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-max">
            <DropdownMenuRadioGroup value={effectiveSource} onValueChange={value => useWorkspacePanel.getState().changeSource(scope, value as ChangesSource)}>
              {(['git', 'session'] as const).map(value => <DropdownMenuRadioItem key={value} value={value} closeOnClick>
                {t(value === 'git' ? 'workspace.changes.workingTree' : 'workspace.changes.session')}
              </DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>} />
      <div ref={scroll} className="workspace-pane-scroll" aria-busy={loading} onScroll={event => { if (active) positions.current[effectiveSource] = event.currentTarget.scrollTop }}>
        {error && (
          <p role="alert" className="workspace-pane-notice">
            {t('workspace.changes.error')}
          </p>
        )}
        {!data && !error && effectiveSource === 'git' ? (
          <div className="file-panel-empty">
            <Spinner className="size-4" />
          </div>
        ) : effectiveSource === 'git' && !data ? null : useGit ? (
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
          <ChangedFileList files={files} cwd={cwd} onSelect={file => useWorkspacePanel.getState().selectFile(scope, { source: 'session', path: file.path, fileRef: file.fileRef, toolCallId: file.toolCallId, messageId: file.messageId, mode: 'changes' })} />
        ) : (
          <p className="file-panel-empty">{t('files.empty')}</p>
        )}
      </div>
    </div>
  )
}
