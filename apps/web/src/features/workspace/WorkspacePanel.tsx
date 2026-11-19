/**
 * [INPUT]: 依赖设备目标、终端能力、带来源会话的文件/目录及显式双列产物总览状态与页面注入的卡片、浏览器占用与各面板。
 * [OUTPUT]: 提供工作区与独立工具内容；附件修改以原会话/标签恢复已有网页，不重放导航；fixedTab 固定面板身份，active 控制后台副作用，多个工具不再互相替换。工作区页签保持瞬间换色，不使用分段滑板。
 * [POS]: workspace 组合入口；本机 HTML 按来源会话展示浏览器并可返回源码；终端仅显式切入时创建，鸿蒙不提供应用内浏览器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { BrowserIcon, CloudIcon, ComputerTerminal01Icon, Folder01Icon, Globe02Icon, SidebarRight01Icon } from '@hugeicons/core-free-icons'
import type { SessionFileChange } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { useContextPanel } from '@/features/workspace/useContextPanel'
import { host, windowTarget } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { clientTerminals } from '@/services/terminal/index.ts'
import { BrowserPane, type BrowserAnnotationActions } from './BrowserPane'
import { TerminalPane } from './TerminalPane'
import { FilesWorkspace } from './FilesWorkspace'
import { WorkspaceDeliverables } from './WorkspaceDeliverables'
import { WorkspaceViewModes } from './WorkspaceToolbar'
import { useWorkspacePanel, type WorkspaceTab } from './store'
import { useEmbeddedBrowserHolder } from './embedded-browser-lease'
import './workspace.css'

const TABS = [
  { id: 'files', icon: Folder01Icon },
  { id: 'terminal', icon: ComputerTerminal01Icon },
] as const

const NO_FILES: SessionFileChange[] = []
type RenderDeliverable = ComponentProps<typeof WorkspaceDeliverables>['renderItem']

/** 工作区可放在右栏或设计主展示区；目录和改动文件由组合层传入，不读取会话 store。 */
export function WorkspacePanel({ cwd, files = NO_FILES, renderDeliverable, browserControl, navigation, navigationOnly = false, fixedTab, active = true, annotation }: { cwd?: string; files?: SessionFileChange[]; renderDeliverable?: RenderDeliverable; browserControl?: ReactNode; navigation?: ReactNode; navigationOnly?: boolean; fixedTab?: WorkspaceTab; active?: boolean; annotation?: BrowserAnnotationActions }) {
  const panel = useContextPanel()
  if ((!fixedTab && !panel.visible) || cwd === undefined) return null
  return <WorkspaceBody key={JSON.stringify(panel.scope)} panel={panel} cwd={cwd} files={files} renderDeliverable={renderDeliverable} browserControl={browserControl} navigation={navigation} navigationOnly={navigationOnly} fixedTab={fixedTab} active={active} annotation={annotation} />
}

function WorkspaceBody({ panel, cwd, files, renderDeliverable, browserControl, navigation, navigationOnly = false, fixedTab, active, annotation }: { panel: ReturnType<typeof useContextPanel>; cwd: string; files: SessionFileChange[]; renderDeliverable?: RenderDeliverable; browserControl?: ReactNode; navigation?: ReactNode; navigationOnly?: boolean; fixedTab?: WorkspaceTab; active: boolean; annotation?: BrowserAnnotationActions }) {
  const { t } = useTranslation()
  const { scope } = panel
  const view = { ...panel.view, tab: (fixedTab ?? panel.view.tab) === 'changes' ? 'files' : fixedTab ?? panel.view.tab }
  const terminalSupport = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  const remote = windowTarget()?.transport === 'relay'
  const unavailable = t('errors.codes.remote_host_unsupported')
  const browserHolder = useEmbeddedBrowserHolder()
  const browserFile = view.navigation?.file
  const annotationBrowser = view.annotationBrowser
  const canvasOwnsBrowser = !annotationBrowser && !browserFile && browserHolder === `canvas:${scope.sessionId}`
  const browserScope = annotationBrowser?.target ?? (browserFile?.origin ? { ...scope, sessionId: browserFile.origin.sessionId } : scope)
  const fileSource = !annotationBrowser && browserFile && view.navigation ? { url: view.navigation.url, open: () => {
    const workspace = useWorkspacePanel.getState()
    workspace.selectFile(scope, { ...browserFile, mode: 'content' })
    workspace.replaceTool(scope, 'browser', 'files')
  } } : undefined
  const embeddedBrowser = host.platform !== 'ohos'
  const browserBackend = embeddedBrowser && browserControl ? view.browserBackend : browserControl ? 'personal' : 'embedded'
  const showBrowserModes = Boolean(browserControl && !navigationOnly)
  const showBrowser = (backend: string) => panel.showBrowser(backend as 'personal' | 'embedded')
  // 设计主展示区把模式切换塞在地址栏一行，用紧凑的切换
  const browserModes = showBrowserModes ? <WorkspaceViewModes value={browserBackend} label={t('workspace.tabs.browser')}
    options={[{ value: 'personal', label: t('browserControl.title') }, ...(embeddedBrowser ? [{ value: 'embedded', label: t('browserControl.embedded') }] : [])]}
    onChange={showBrowser} /> : null
  // 其余情况浏览器的第一行就是页头：和改动、文件、终端同一套页签（图标加文字）、同样的行高和边距，从别的空间切过来收起按钮不挪位。
  // 百智办公浏览器的标签行和地址栏在页头下面；没有系统浏览器可选时页头没东西可放，收起留在地址栏一行
  const browserModeTabs = showBrowserModes ? <Tabs value={browserBackend} onValueChange={showBrowser}>
    <TabsList indicator={false} className="workspace-tab-list" aria-label={t('workspace.tabs.browser')}>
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
      <Tabs value={view.tab} onValueChange={(tab) => { panel.show(tab as WorkspaceTab); if (tab === 'terminal') { const entry = clientTerminals.workspace(scope); void entry.firstOpen().catch(error => notifyError(error)) } }} className="workspace-tabs">
        {!fixedTab && (view.tab !== 'browser' || remote || navigation && (browserBackend !== 'embedded' || canvasOwnsBrowser)) && <div className={`workspace-header${navigation ? ' design-surface-header' : ''}`}>
          {navigation ?? <TabsList indicator={false} className="workspace-tab-list" aria-label={t('workspace.title')}>
            {TABS.map((tab) => (
              <TabsTrigger key={tab.id} value={tab.id} className="workspace-tab"
                disabled={tab.id === 'terminal' && !terminalSupport}
                title={tab.id === 'terminal' && !terminalSupport ? t('errors.codes.terminal_unavailable') : t('workspace.tabs.' + tab.id)}
                aria-label={t('workspace.tabs.' + tab.id)}>
                <HugeiconsIcon icon={tab.icon} size={15} />
                <span className="workspace-tab-label">{t('workspace.tabs.' + tab.id)}</span>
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
                  <BrowserPane annotation={annotation} fileSource={fileSource} scope={browserScope} active={active && view.tab === 'browser' && browserBackend === 'embedded'} navigation={annotationBrowser ? null : view.navigation} annotationEdit={annotationBrowser?.edit} onAnnotationEditHandled={requestId => useWorkspacePanel.getState().completeAnnotationEdit(scope, requestId)} surfaceNavigation={navigation} navigationOnly={navigationOnly}
                    toolbarStart={inPanel ? undefined : browserModes} toolbarEnd={modeRow ? undefined : collapseButton} />
                </div>
              </>}
            </div>}
          </div>}
        </TabsContent>}
        {(!fixedTab || fixedTab === 'terminal') && <TabsContent value="terminal" keepMounted className="workspace-tab-body">
          {terminalSupport ? <TerminalPane scope={scope} active={active && view.tab === 'terminal'} /> : <p role="status" className="p-4 text-sm text-muted-foreground">{t('errors.codes.terminal_unavailable')}</p>}
        </TabsContent>}
        {(!fixedTab || fixedTab === 'files' || fixedTab === 'changes') && <TabsContent value="files" keepMounted className="workspace-tab-body">
          {view.deliverables && renderDeliverable ? <WorkspaceDeliverables items={view.deliverables} origin={view.directoryOrigin ?? { sessionId: scope.sessionId, cwd }} onOpenFile={panel.openWorkspaceFile} renderItem={renderDeliverable} />
            : <FilesWorkspace scope={scope} cwd={cwd} files={files} view={view} active={active && view.tab === 'files'} />}
        </TabsContent>}
      </Tabs>
    </aside>
  )
}
