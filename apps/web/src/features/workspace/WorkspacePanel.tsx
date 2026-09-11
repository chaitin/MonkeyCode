import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ComputerTerminal01Icon, Folder01Icon, GitCompareIcon, Globe02Icon, SidebarRight01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { useContextPanel } from '@/shared/layout/useContextPanel'
import { useSessions } from '@/features/sessions/store'
import { BrowserPane } from './BrowserPane'
import { TerminalPane } from './TerminalPane'
import { FilesPane } from './FilesPane'
import { ChangesPane } from './ChangesPane'
import { FileViewer } from './FileViewer'
import type { WorkspaceTab } from './store'
import '../sessions/session-results.css'
import './workspace.css'

const TABS = [
  { id: 'changes', icon: GitCompareIcon },
  { id: 'files', icon: Folder01Icon },
  { id: 'terminal', icon: ComputerTerminal01Icon },
  { id: 'browser', icon: Globe02Icon },
] as const

export function WorkspacePanel() {
  const panel = useContextPanel()
  const session = useSessions((s) => s.views[panel.scope.sessionId])
  if (!panel.visible || !session) return null
  return <WorkspaceBody key={JSON.stringify(panel.scope)} panel={panel} cwd={session.cwd} files={session.files} />
}

function WorkspaceBody({ panel, cwd, files }: { panel: ReturnType<typeof useContextPanel>; cwd: string; files: import('@monkeyai/protocol').SessionFileChange[] }) {
  const { t } = useTranslation()
  const { scope, view } = panel
  const [changeCount, setChangeCount] = useState<number | null>(null)
  const changesSource = view.changesSource ?? (view.changes?.source === 'session' ? 'session' : 'git')
  const count = changesSource === 'session' ? files.length : changeCount
  const selectionKey = (value: import('./store').FileSelection) => JSON.stringify([scope, value.source, value.path, value.toolCallId, value.messageId])
  return (
    <aside className="workspace-panel" aria-label={t('workspace.title')}>
      <Tabs value={view.tab} onValueChange={(tab) => panel.show(tab as WorkspaceTab)} className="workspace-tabs">
        <div className="workspace-header">
          <TabsList className="workspace-tab-list" aria-label={t('workspace.title')}>
            {TABS.map((tab) => (
              <TabsTrigger key={tab.id} value={tab.id} className="workspace-tab"
                title={t('workspace.tabs.' + tab.id)}
                aria-label={t('workspace.tabs.' + tab.id) + (tab.id === 'changes' && count ? ', ' + t('files.changed', { count }) : '')}>
                <HugeiconsIcon icon={tab.icon} size={15} />
                <span className="workspace-tab-label">{t('workspace.tabs.' + tab.id)}</span>
                {tab.id === 'changes' && count !== null && count > 0 && <span className="workspace-tab-count" aria-hidden="true">{count > 999 ? '999+' : count}</span>}
              </TabsTrigger>
            ))}
          </TabsList>
          <Button variant="ghost" size="icon-sm" className="workspace-collapse shrink-0 text-muted-foreground" aria-label={t('workspace.close')} title={t('workspace.close')} onClick={panel.hide}>
            <HugeiconsIcon icon={SidebarRight01Icon} size={16} />
          </Button>
        </div>
        <TabsContent value="browser" keepMounted className="workspace-tab-body">
          <BrowserPane scope={scope} active={view.tab === 'browser'} navigation={view.navigation} />
        </TabsContent>
        <TabsContent value="terminal" keepMounted className="workspace-tab-body">
          <TerminalPane scope={scope} active={view.tab === 'terminal'} />
        </TabsContent>
        <TabsContent value="files" keepMounted className="workspace-tab-body">
          <div className="workspace-pane-page" hidden={Boolean(view.files)}>
            <FilesPane scope={scope} cwd={cwd} directory={view.directory ?? ''} active={view.tab === 'files' && !view.files} />
          </div>
          {view.files && (
            <FileViewer key={selectionKey(view.files)} scope={scope} file={view.files} cwd={cwd} active={view.tab === 'files'} />
          )}
        </TabsContent>
        <TabsContent value="changes" keepMounted className="workspace-tab-body">
          <div className="workspace-pane-page" hidden={Boolean(view.changes)}>
            <ChangesPane scope={scope} cwd={cwd} files={files} source={changesSource} active={view.tab === 'changes' && !view.changes} onCountChange={setChangeCount} />
          </div>
          {view.changes && (
            <FileViewer key={selectionKey(view.changes)} scope={scope} file={view.changes} cwd={cwd} active={view.tab === 'changes'} />
          )}
        </TabsContent>
      </Tabs>
    </aside>
  )
}
