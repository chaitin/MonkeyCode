/**
 * [INPUT]: 依赖设计准入订阅、WorkbenchTools、WorkspacePanel、画布内容及显式工具开关。
 * [OUTPUT]: 附件修改优先展示原始实时网页且不重载；为所有会话装配同一棵工具树，启用画布或交换面板不重挂文件与终端；节点预览打开对应浏览器内容，整份 PPT 预览由画布自行发起；将页面提供的产物卡片透传到文件面板，保留窄列样式与草稿操作。
 * [POS]: SessionPage 的工具组合层；显式 HTML 文件导航优先于画布预览和检索占用；设计能力只扩展画布和浏览器内容，保留通知与重同步。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { cloneElement, isValidElement, useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import type { WorkbenchTool } from '@/shared/session-ui-state'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import type { CanvasNode, SessionFileChange } from '@monkeyai/protocol'
import { host, windowTarget } from '@/services/host'
import { onDesignNotification } from '@/services/design'
import { useDesignAvailable } from '@/services/design/availability'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { useSessions } from '@/features/sessions/store'
import { BrowserPane, type BrowserAnnotationActions } from '@/features/workspace/BrowserPane'
import { useWorkspacePanel, type BrowserNavigation } from '@/features/workspace/store'
import { WorkbenchTools } from '@/features/workspace/WorkbenchTools'
import { WorkspacePanel } from '@/features/workspace/WorkspacePanel'
import { WorkspaceCanvasEntry } from '@/features/workspace/WorkspaceCanvasEntry'
import { BrowserControlPanel } from '@/features/browser-control/BrowserControl'
import { claimEmbeddedBrowser, releaseEmbeddedBrowser } from '@/features/workspace/embedded-browser-lease'
import { DesignBrowserSurface } from './DesignBrowserSurface'
import '@/features/workspace/workspace.css'

export function SessionTools({ sessionId, scope, navigation, preview, deck = Boolean(preview?.deck), panels, onOpenPanel, onReplacePanel, onClosePanel, cwd, files, canvasDisabled, onEnableCanvas, renderDeliverable, design = false, children, annotation }: {
  sessionId: string
  scope: WorkspaceScope
  navigation: BrowserNavigation | null
  preview?: { designPath: string; nodes: CanvasNode[]; focusedNodeId?: string; revision?: number; deck: boolean }
  deck?: boolean
  panels: WorkbenchTool[]
  onOpenPanel(tool: WorkbenchTool): void
  onReplacePanel(from: WorkbenchTool, to: WorkbenchTool): void
  onClosePanel(tool: WorkbenchTool): void
  cwd?: string
  files?: SessionFileChange[]
  renderDeliverable?: ComponentProps<typeof WorkspacePanel>['renderDeliverable']
  canvasDisabled?: boolean
  onEnableCanvas?(): Promise<void>
  design?: boolean
  annotation?: BrowserAnnotationActions
  children?: ReactNode
}) {
  const designAvailable = useDesignAvailable()
  const remote = windowTarget()?.transport === 'relay'
  const [researchHold, setResearchHold] = useState(false)
  const annotationBrowser = useWorkspacePanel(state => state.views[`${scope.accountId}:${scope.sessionId}`]?.annotationBrowser)
  // 设计预览需要应用内视图；鸿蒙仅保留普通工具里的个人浏览器。
  const embeddedBrowser = host.platform !== 'ohos'
  const [previewNodeId, setPreviewNodeId] = useState<string>()
  const leaseId = `canvas:${sessionId}`
  const browserActive = design && !remote && embeddedBrowser && panels.includes('browser')
  const canvasBrowserActive = browserActive && !navigation?.file && !annotationBrowser
  // 通知恢复后补读断线期间的画布与设计状态，不改变用户的面板开关。
  useEffect(() => design ? onDesignNotification({
    canvasChanged: value => useDesignCanvas.getState().changed(value),
    canvasActivity: value => useDesignCanvas.getState().activityChanged(value),
    juryChanged: value => useDesignCanvas.getState().juryChanged(value),
    stateChanged: ({ sessionId: id, design }) => useSessions.getState().applyDesign(id, design),
    resync: () => {
      void useDesignCanvas.getState().resync(sessionId).catch(() => {})
      useSessions.getState().reloadDesign(sessionId)
    },
  }) : undefined, [design, sessionId])
  useEffect(() => { setResearchHold(false); setPreviewNodeId(undefined) }, [scope.accountId, sessionId])
  useEffect(() => {
    if (canvasBrowserActive) claimEmbeddedBrowser(leaseId)
    else releaseEmbeddedBrowser(leaseId)
    return () => releaseEmbeddedBrowser(leaseId)
  }, [canvasBrowserActive, leaseId])
  useEffect(() => design && !remote ? host.browser.onResearch?.(target => {
    if (target.accountId !== scope.accountId || target.sessionId !== sessionId || target.phase === 'done' || !/^https?:/i.test(target.url)) return
    setResearchHold(true)
  }) : undefined, [design, remote, scope.accountId, sessionId])
  useEffect(() => design && !remote ? host.browser.onBuiltinVisibility?.(target => {
    if (target.accountId !== scope.accountId || target.sessionId !== sessionId) return
    if (target.visible) { setResearchHold(true); onOpenPanel('browser') }
    else onClosePanel('browser')
  }) : undefined, [design, remote, scope.accountId, sessionId, onOpenPanel, onClosePanel])
  useEffect(() => {
    if (!design || remote) return
    void host.browser.reportBuiltinVisibility?.(scope, browserActive).catch(() => {})
  }, [design, remote, scope, browserActive])
  const openPreview = (nodeId?: string) => {
    useWorkspacePanel.getState().leaveHtmlPreview(scope)
    setPreviewNodeId(nodeId)
    setResearchHold(false)
    onReplacePanel('canvas', 'browser')
  }
  const imagePreview = preview?.nodes.some(node => node.id === previewNodeId && node.type === 'image')
  return <WorkbenchTools key={JSON.stringify(scope)} scope={scope} panels={panels} onReplace={onReplacePanel} onClose={onClosePanel} browser={!design || embeddedBrowser}
      renderCanvas={() => !design
        ? <WorkspaceCanvasEntry unavailable={!designAvailable} disabled={canvasDisabled || !onEnableCanvas} onEnable={onEnableCanvas ?? (async () => {})} />
        : <div className="design-surface-pane">{isValidElement(children)
        ? cloneElement(children, { onPreview: openPreview } as Record<string, unknown>)
        : children}</div>}
      renderPanel={(tool, active) => {
        if (tool !== 'browser' || !design || annotationBrowser || navigation?.file || (remote && !preview)) return <WorkspacePanel annotation={annotation} cwd={cwd} files={files} renderDeliverable={renderDeliverable} fixedTab={tool} active={active} navigationOnly={deck}
          browserControl={host.features?.browserControl !== false && <BrowserControlPanel scope={scope} active={active && tool === 'browser'} />} />
        return <div className={`design-surface-pane ${preview ? 'is-preview' : 'is-browser'}`}>
          {researchHold ? <BrowserPane annotation={annotation} scope={scope} active={active} navigation={null} navigationOnly={deck} />
            : preview ? <DesignBrowserSurface annotation={annotation} scope={scope} {...preview} deck={preview.deck && !imagePreview} focusedNodeId={previewNodeId} active={active} navigation={navigation} navigationOnly={deck} />
            : <BrowserPane annotation={annotation} scope={scope} active={active} navigation={navigation} navigationOnly={deck} />}
        </div>
      }} />
}
