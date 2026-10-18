/**
 * [INPUT]: 依赖设备目标、终端能力、工作区状态、浏览器占用与各面板。
 * [OUTPUT]: 提供WorkspacePanel，组合当前会话的工作区页签。
 * [POS]: workspace 组合入口；终端按目标能力开放，只有用户切入页签产生创建意图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ComputerTerminal01Icon, Folder01Icon, GitCompareIcon, SidebarRight01Icon } from '@hugeicons/core-free-icons'
import type { SessionFileChange } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { useContextPanel } from '@/features/workspace/useContextPanel'
import { windowTarget } from '@/services/host'
import { clientTerminals } from '@/services/terminal/index.ts'
import { BrowserPane } from './BrowserPane'
import { TerminalPane } from './TerminalPane'
import { FilesPane } from './FilesPane'
import { ChangesPane } from './ChangesPane'
import { FileViewer } from './FileViewer'
import { WorkspaceViewModes } from './WorkspaceToolbar'
import type { FileSelection, WorkspaceTab } from './store'
import { useEmbeddedBrowserHolder } from './embedded-browser-lease'
import './workspace.css'

const TABS = [
  { id: 'changes', icon: GitCompareIcon },
  { id: 'files', icon: Folder01Icon },
  { id: 'terminal', icon: ComputerTerminal01Icon },
] as const

const NO_FILES: SessionFileChange[] = []

/** 右栏工作区。当前会话的工作目录和改动文件由壳层从会话投影里取出传进来，这里不读会话 store。 */
export function WorkspacePanel({ cwd, files = NO_FILES, browserControl }: { cwd?: string; files?: SessionFileChange[]; browserControl?: ReactNode }) {
  const panel = useContextPanel()
  if (!panel.visible || cwd === undefined) return null
  return <WorkspaceBody key={JSON.stringify(panel.scope)} panel={panel} cwd={cwd} files={files} browserControl={browserControl} />
}

function WorkspaceBody({ panel, cwd, files, browserControl }: { panel: ReturnType<typeof useContextPanel>; cwd: string; files: SessionFileChange[]; browserControl?: ReactNode }) {
  const { t } = useTranslation()
  const { scope, view } = panel
  const terminalSupport = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  const remote = windowTarget()?.transport === 'relay'
  const unavailable = t('errors.codes.remote_host_unsupported')
  const canvasOwnsBrowser = useEmbeddedBrowserHolder() === `canvas:${scope.sessionId}`
  const [changeCount, setChangeCount] = useState<number | null>(null)
  const browserBackend = browserControl ? view.browserBackend : 'embedded'
  const changesSource = view.changesSource ?? (view.changes?.source === 'session' ? 'session' : 'git')
  const count = changesSource === 'session' ? files.length : changeCount
  const selectionKey = (value: FileSelection) => JSON.stringify([scope, value.source, value.path, value.toolCallId, value.messageId])
  const browserModes = browserControl ? <WorkspaceViewModes value={browserBackend} label={t('workspace.tabs.browser')}
    options={[{ value: 'personal', label: t('browserControl.title') }, { value: 'embedded', label: t('browserControl.embedded') }]}
    onChange={backend => panel.showBrowser(backend as 'personal' | 'embedded')} /> : null
  const collapseButton = <Button variant="ghost" size="icon-sm" className="workspace-collapse shrink-0 text-muted-foreground" aria-label={t('workspace.close')} title={t('workspace.close')} onClick={panel.hide}>
    <HugeiconsIcon icon={SidebarRight01Icon} size={16} />
  </Button>
  return (
    <aside className="workspace-panel" aria-label={t('workspace.title')}>
      <Tabs value={view.tab} onValueChange={(tab) => { panel.show(tab as WorkspaceTab); if (tab === 'terminal') { const entry = clientTerminals.session(scope); void entry.firstOpen().catch(error => entry.report(error)) } }} className="workspace-tabs">
        {(view.tab !== 'browser' || remote) && <div className="workspace-header">
          <TabsList className="workspace-tab-list" aria-label={t('workspace.title')}>
            {TABS.map((tab) => (
              <TabsTrigger key={tab.id} value={tab.id} className="workspace-tab"
                disabled={tab.id === 'terminal' && !terminalSupport}
                title={tab.id === 'terminal' && !terminalSupport ? t('errors.codes.terminal_unavailable') : t('workspace.tabs.' + tab.id)}
                aria-label={t('workspace.tabs.' + tab.id) + (tab.id === 'changes' && count ? ', ' + t('files.changed', { count }) : '')}>
                <HugeiconsIcon icon={tab.icon} size={15} />
                <span className="workspace-tab-label">{t('workspace.tabs.' + tab.id)}</span>
                {tab.id === 'changes' && count !== null && count > 0 && <span className="workspace-tab-count" aria-hidden="true">{count > 999 ? '999+' : count}</span>}
              </TabsTrigger>
            ))}
          </TabsList>
          {collapseButton}
        </div>}
        <TabsContent value="browser" keepMounted className="workspace-tab-body">
          {remote ? <p role="status" className="p-4 text-sm text-muted-foreground">{unavailable}</p> :
          <div className="browser-workspace-body">
            <div className="browser-workspace-view" hidden={browserBackend !== 'personal'}>
              <div className="browser-workspace-mode-row">{browserModes}{collapseButton}</div>
              {browserControl}
            </div>
            <div className="browser-workspace-view" hidden={browserBackend !== 'embedded'}>
              {canvasOwnsBrowser ? <>
                <div className="browser-workspace-mode-row">{browserModes}{collapseButton}</div>
                <p className="browser-canvas-notice">{t('workspace.browser.shownOnCanvas')}</p>
              </> : <div className="workspace-embedded-browser">
                <BrowserPane scope={scope} active={view.tab === 'browser' && browserBackend === 'embedded'} navigation={view.navigation} toolbarStart={browserModes} toolbarEnd={collapseButton} />
              </div>}
            </div>
          </div>}
        </TabsContent>
        <TabsContent value="terminal" keepMounted className="workspace-tab-body">
          {terminalSupport ? <TerminalPane scope={scope} active={view.tab === 'terminal'} /> : <p role="status" className="p-4 text-sm text-muted-foreground">{t('errors.codes.terminal_unavailable')}</p>}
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
