/**
 * [INPUT]: 依赖设备目标、终端能力、带来源会话的文件/目录状态、浏览器占用与各面板。
 * [OUTPUT]: 提供工作区与独立工具内容；fixedTab 固定面板身份，active 控制后台副作用，多个工具不再互相替换。
 * [POS]: workspace 组合入口；终端按目标能力开放，只有用户切入页签产生创建意图。鸿蒙不提供应用内浏览器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { BrowserIcon, CloudIcon, ComputerTerminal01Icon, Folder01Icon, GitCompareIcon, Globe02Icon, SidebarRight01Icon } from '@hugeicons/core-free-icons'
import type { SessionFileChange } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { useContextPanel } from '@/features/workspace/useContextPanel'
import { host, windowTarget } from '@/services/host'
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

/** 工作区可放在右栏或设计主展示区；目录和改动文件由组合层传入，不读取会话 store。 */
export function WorkspacePanel({ cwd, files = NO_FILES, browserControl, navigation, navigationOnly = false, fixedTab, active = true }: { cwd?: string; files?: SessionFileChange[]; browserControl?: ReactNode; navigation?: ReactNode; navigationOnly?: boolean; fixedTab?: WorkspaceTab; active?: boolean }) {
  const panel = useContextPanel()
  if ((!fixedTab && !panel.visible) || cwd === undefined) return null
  return <WorkspaceBody key={JSON.stringify(panel.scope)} panel={panel} cwd={cwd} files={files} browserControl={browserControl} navigation={navigation} navigationOnly={navigationOnly} fixedTab={fixedTab} active={active} />
}

function WorkspaceBody({ panel, cwd, files, browserControl, navigation, navigationOnly = false, fixedTab, active }: { panel: ReturnType<typeof useContextPanel>; cwd: string; files: SessionFileChange[]; browserControl?: ReactNode; navigation?: ReactNode; navigationOnly?: boolean; fixedTab?: WorkspaceTab; active: boolean }) {
  const { t } = useTranslation()
  const { scope } = panel
  const view = fixedTab ? { ...panel.view, tab: fixedTab } : panel.view
  const terminalSupport = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  const remote = windowTarget()?.transport === 'relay'
  const unavailable = t('errors.codes.remote_host_unsupported')
  const canvasOwnsBrowser = useEmbeddedBrowserHolder() === `canvas:${scope.sessionId}`
  const embeddedBrowser = host.platform !== 'ohos'
  const [changeCount, setChangeCount] = useState<number | null>(null)
  const browserBackend = embeddedBrowser && browserControl ? view.browserBackend : browserControl ? 'personal' : 'embedded'
  const changesSource = view.changesSource ?? (view.changes?.source === 'session' ? 'session' : 'git')
  const count = changesSource === 'session' ? files.length : changeCount
  const selectionKey = (value: FileSelection) => JSON.stringify([scope, value.origin, value.source, value.path, value.toolCallId, value.messageId])
  const showBrowserModes = Boolean(browserControl && !navigationOnly)
  const showBrowser = (backend: string) => panel.showBrowser(backend as 'personal' | 'embedded')
  // 设计主展示区把模式切换塞在地址栏一行，用紧凑的切换
  const browserModes = showBrowserModes ? <WorkspaceViewModes value={browserBackend} label={t('workspace.tabs.browser')}
    options={[{ value: 'personal', label: t('browserControl.title') }, ...(embeddedBrowser ? [{ value: 'embedded', label: t('browserControl.embedded') }] : [])]}
    onChange={showBrowser} /> : null
  // 其余情况浏览器的第一行就是页头：和改动、文件、终端同一套页签（图标加文字）、同样的行高和边距，从别的空间切过来收起按钮不挪位。
  // 百智办公浏览器的标签行和地址栏在页头下面；没有系统浏览器可选时页头没东西可放，收起留在地址栏一行
  const browserModeTabs = showBrowserModes ? <Tabs value={browserBackend} onValueChange={showBrowser}>
    <TabsList className="workspace-tab-list" aria-label={t('workspace.tabs.browser')}>
      <TabsTrigger value="personal" className="workspace-tab" title={t('browserControl.title')}>
        <HugeiconsIcon icon={BrowserIcon} size={15} />
        <span className="workspace-tab-label">{t('browserControl.title')}</span>
      </TabsTrigger>
      {embeddedBrowser && <TabsTrigger value="embedded" className="workspace-tab" title={t('browserControl.embedded')}>
        <HugeiconsIcon icon={Globe02Icon} size={15} />
        <span className="workspace-tab-label">{t('browserControl.embedded')}</span>
      </TabsTrigger>}
      {/* 云浏览器还没做，先占位置灰 */}
      <TabsTrigger value="cloud" className="workspace-tab" disabled title={t('browserControl.cloudSoon')}>
        <HugeiconsIcon icon={CloudIcon} size={15} />
        <span className="workspace-tab-label">{t('browserControl.cloud')}</span>
      </TabsTrigger>
    </TabsList>
  </Tabs> : null
  const inPanel = !navigation && !fixedTab
  const modeRow = inPanel && showBrowserModes
  const collapseButton = navigation || fixedTab ? null : <Button variant="ghost" size="icon-sm" className="workspace-collapse shrink-0 text-muted-foreground" aria-label={t('workspace.close')} title={t('workspace.close')} onClick={panel.hide}>
    <HugeiconsIcon icon={SidebarRight01Icon} size={16} />
  </Button>
  const modeHeader = (browserModeTabs || collapseButton) && <div className="workspace-header browser-workspace-mode-row">{browserModeTabs}{collapseButton}</div>
  return (
    <aside className="workspace-panel" aria-label={t('workspace.title')}>
      <Tabs value={view.tab} onValueChange={(tab) => { panel.show(tab as WorkspaceTab); if (tab === 'terminal') { const entry = clientTerminals.session(scope); void entry.firstOpen().catch(error => entry.report(error)) } }} className="workspace-tabs">
        {!fixedTab && (view.tab !== 'browser' || remote || navigation && (browserBackend !== 'embedded' || canvasOwnsBrowser)) && <div className={`workspace-header${navigation ? ' design-surface-header' : ''}`}>
          {navigation ?? <TabsList className="workspace-tab-list" aria-label={t('workspace.title')}>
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
          </TabsList>}
          {collapseButton}
        </div>}
        {(!fixedTab || fixedTab === 'browser') && <TabsContent value="browser" keepMounted className="workspace-tab-body">
          {remote ? <p role="status" className="p-4 text-sm text-muted-foreground">{unavailable}</p> :
          <div className="browser-workspace-body">
            <div className="browser-workspace-view" hidden={browserBackend !== 'personal'}>
              {modeHeader}
              {browserControl}
            </div>
            {embeddedBrowser && <div className="browser-workspace-view" hidden={browserBackend !== 'embedded'}>
              {canvasOwnsBrowser ? <>
                {modeHeader}
                <p className="browser-canvas-notice">{t('workspace.browser.shownOnCanvas')}</p>
              </> : <>
                {modeRow && modeHeader}
                <div className="workspace-embedded-browser">
                  <BrowserPane scope={scope} active={active && view.tab === 'browser' && browserBackend === 'embedded'} navigation={view.navigation} surfaceNavigation={navigation} navigationOnly={navigationOnly}
                    toolbarStart={inPanel ? undefined : browserModes} toolbarEnd={modeRow ? undefined : collapseButton} />
                </div>
              </>}
            </div>}
          </div>}
        </TabsContent>}
        {(!fixedTab || fixedTab === 'terminal') && <TabsContent value="terminal" keepMounted className="workspace-tab-body">
          {terminalSupport ? <TerminalPane scope={scope} active={active && view.tab === 'terminal'} /> : <p role="status" className="p-4 text-sm text-muted-foreground">{t('errors.codes.terminal_unavailable')}</p>}
        </TabsContent>}
        {(!fixedTab || fixedTab === 'files') && <TabsContent value="files" keepMounted className="workspace-tab-body">
          <div className="workspace-pane-page" hidden={Boolean(view.files)}>
            <FilesPane scope={scope} cwd={cwd} directory={view.directory ?? ''} origin={view.directoryOrigin} active={active && view.tab === 'files' && !view.files} />
          </div>
          {view.files && (
            <FileViewer key={selectionKey(view.files)} scope={scope} file={view.files} cwd={cwd} active={active && view.tab === 'files'} hideToolbar={Boolean(navigation && navigationOnly && view.files.mode === 'preview' && /\.pptx$/i.test(view.files.path))} />
          )}
        </TabsContent>}
        {(!fixedTab || fixedTab === 'changes') && <TabsContent value="changes" keepMounted className="workspace-tab-body">
          <div className="workspace-pane-page" hidden={Boolean(view.changes)}>
            <ChangesPane scope={scope} cwd={cwd} files={files} source={changesSource} active={active && view.tab === 'changes' && !view.changes} onCountChange={setChangeCount} />
          </div>
          {view.changes && (
            <FileViewer key={selectionKey(view.changes)} scope={scope} file={view.changes} cwd={cwd} active={active && view.tab === 'changes'} />
          )}
        </TabsContent>}
      </Tabs>
    </aside>
  )
}
