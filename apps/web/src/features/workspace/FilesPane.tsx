import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon, File01Icon, Folder01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import type { WorkspaceDirectory, WorkspaceFileEntry } from '@monkeyai/protocol'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { connect } from '@/services/acp'
import { useWorkspacePanel } from './store'

export function FilesPane({ scope, cwd, active }: { scope: WorkspaceScope; cwd: string; active: boolean }) {
  const { t } = useTranslation()
  const [revision, setRevision] = useState(0)
  return (
    <div className="workspace-files">
      <div className="workspace-pane-toolbar">
        <span title={cwd}>{cwd.split(/[\\/]/).at(-1) || cwd}</span>
        <Button variant="ghost" size="xs" onClick={() => setRevision((value) => value + 1)}>
          {t('files.refresh')}
        </Button>
      </div>
      <div className="workspace-pane-scroll">
        <Directory key={JSON.stringify([scope, revision])} scope={scope} path="" active={active} depth={0} />
      </div>
    </div>
  )
}

function Directory({ scope, path, active, depth }: { scope: WorkspaceScope; path: string; active: boolean; depth: number }) {
  const { t } = useTranslation()
  const [listing, setListing] = useState<WorkspaceDirectory | null>(null)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(false)
  const [offset, setOffset] = useState(0)
  const [retry, setRetry] = useState(0)
  const loadedOffset = useRef(-1)
  useEffect(() => {
    if (!active || loadedOffset.current === offset) return
    let current = true
    setLoading(true)
    setError(false)
    void connect()
      .then(async (agent) => {
        if (!current) return
        const next = await agent.request<WorkspaceDirectory>('_monkeyai/workspace/list', { sessionId: scope.sessionId, path, offset })
        if (current) {
          loadedOffset.current = offset
          setListing((previous) => (offset && previous ? { ...next, entries: [...previous.entries, ...next.entries] } : next))
        }
      })
      .catch(() => {
        if (current) setError(true)
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [scope.accountId, scope.sessionId, path, offset, active, retry])
  return (
    <>
      {listing?.entries.map((entry) => (
        <FileEntry key={entry.path} entry={entry} scope={scope} active={active} depth={depth} />
      ))}
      {loading && (
        <span className="workspace-tree-notice">
          <Spinner className="size-3" />
        </span>
      )}
      {error && (
        <Button variant="ghost" size="xs" onClick={() => setRetry((value) => value + 1)}>
          {t('workspace.files.retry')}
        </Button>
      )}
      {listing && !listing.entries.length && !loading && <p className="workspace-tree-notice">{t('workspace.files.empty')}</p>}
      {listing?.nextOffset !== null && listing?.nextOffset !== undefined && (
        <Button variant="ghost" size="xs" disabled={loading} onClick={() => setOffset(listing.nextOffset!)}>
          {t('workspace.files.more')}
        </Button>
      )}
    </>
  )
}

function FileEntry({ entry, scope, active, depth }: { entry: WorkspaceFileEntry; scope: WorkspaceScope; active: boolean; depth: number }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const folder = entry.kind === 'directory'
  return (
    <div>
      <Button
        variant="ghost"
        className="workspace-file-entry"
        style={{ paddingLeft: 8 + depth * 14 }}
        disabled={entry.kind === 'symlink'}
        title={entry.kind === 'symlink' ? t('workspace.files.symlink') : entry.path}
        aria-expanded={folder ? open : undefined}
        onClick={() =>
          folder
            ? setOpen(!open)
            : useWorkspacePanel
                .getState()
                .selectFile(scope, { source: 'workspace', path: entry.path, mode: /\.(html?|md|markdown|svg|png|jpe?g|gif|webp)$/i.test(entry.path) ? 'preview' : 'content' })
        }
      >
        {folder ? <HugeiconsIcon icon={ArrowRight01Icon} size={10} className="workspace-tree-arrow" data-open={open || undefined} /> : <span className="workspace-tree-spacer" />}
        <HugeiconsIcon icon={folder ? Folder01Icon : File01Icon} size={14} />
        <span>{entry.name}</span>
      </Button>
      {folder && open && <Directory scope={scope} path={entry.path} active={active} depth={depth + 1} />}
    </div>
  )
}
