/**
 * [INPUT]: 依赖设计画布、浏览器、独立工作区面板及显式工具开关。
 * [OUTPUT]: 会话工具菜单可打开多个工具，工具区不额外显示会话名或标题，变更数量合并进导航；所有面板保留左上角切换，PPT 仅画布内接管预览导航；切换替换当前面板，不追加窗口。全部关闭时隐藏工具区且保留已挂载内容，检索不抢开关。
 * [POS]: 设计会话主展示区；只在浏览器面板可见时持有原生浏览器，保留设计通知与重同步。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { cloneElement, isValidElement, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { WorkbenchTool } from '@/shared/session-ui-state'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import type { CanvasNode } from '@monkeyai/protocol'
import { host } from '@/services/host'
import { onDesignNotification } from '@/services/design'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { useSessions } from '@/features/sessions/store'
import { BrowserPane } from '@/features/workspace/BrowserPane'
import { DesignSurfaceNavigation } from '@/features/workspace/DesignSurfaceNavigation'
import { clientTerminals } from '@/services/terminal/index.ts'
import { WorkbenchPanels } from '@/features/workspace/WorkbenchPanels'
import type { DeliveryPreviewAction } from '@/shared/delivery-preview'
import { useWorkspacePanel, type WorkspaceTab } from '@/features/workspace/store'
import { claimEmbeddedBrowser, releaseEmbeddedBrowser } from '@/features/workspace/embedded-browser-lease'
import { requestDeliveryPreview } from '@/features/design-canvas/delivery-preview'
import { DesignBrowserSurface } from './DesignBrowserSurface'
import '@/features/workspace/workspace.css'

export function DesignSessionCanvas({ sessionId, scope, navigation, preview, deck = Boolean(preview?.deck), panels, onOpenPanel, onReplacePanel, onClosePanel, onReorder, workspace, children }: {
  sessionId: string
  scope: WorkspaceScope
  navigation: { id: number; url: string } | null
  preview?: { designPath: string; nodes: CanvasNode[]; focusedNodeId?: string; revision?: number; deck: boolean }
  deck?: boolean
  panels: WorkbenchTool[]
  onOpenPanel(tool: WorkbenchTool): void
  onReplacePanel(from: WorkbenchTool, to: WorkbenchTool): void
  onClosePanel(tool: WorkbenchTool): void
  onReorder(panels: WorkbenchTool[]): void
  workspace?(tab: WorkspaceTab, active: boolean): ReactNode
  children: ReactNode
}) {
  const [researchHold, setResearchHold] = useState(false)
  // 鸿蒙没有可用的应用内网页视图：不持有原生浏览器，也不给导航留浏览器入口。
  const embeddedBrowser = host.platform !== 'ohos'
  const changeCount = useWorkspacePanel(state => state.views[`${scope.accountId}:${sessionId}`]?.changeCount)
  const [previewNodeId, setPreviewNodeId] = useState<string>()
  const leaseId = `canvas:${sessionId}`
  const browserActive = panels.includes('browser')
  const terminalAvailable = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  // 通知恢复后补读断线期间的画布与设计状态，不改变用户的面板开关。
  useEffect(() => onDesignNotification({
    canvasChanged: value => useDesignCanvas.getState().changed(value),
    canvasActivity: value => useDesignCanvas.getState().activityChanged(value),
    juryChanged: value => useDesignCanvas.getState().juryChanged(value),
    stateChanged: ({ sessionId: id, design }) => useSessions.getState().applyDesign(id, design),
    resync: () => {
      void useDesignCanvas.getState().resync(sessionId).catch(() => {})
      useSessions.getState().reloadDesign(sessionId)
    },
  }), [sessionId])
  useEffect(() => { setResearchHold(false); setPreviewNodeId(undefined) }, [scope.accountId, sessionId])
  useEffect(() => {
    if (browserActive) claimEmbeddedBrowser(leaseId)
    else releaseEmbeddedBrowser(leaseId)
    return () => releaseEmbeddedBrowser(leaseId)
  }, [browserActive, leaseId])
  useEffect(() => host.browser.onResearch?.(target => {
    if (target.accountId !== scope.accountId || target.sessionId !== sessionId || target.phase === 'done' || !/^https?:/i.test(target.url)) return
    setResearchHold(true)
  }), [scope.accountId, sessionId])
  useEffect(() => host.browser.onBuiltinVisibility?.(target => {
    if (target.accountId !== scope.accountId || target.sessionId !== sessionId) return
    if (target.visible) { setResearchHold(true); onOpenPanel('browser') }
    else onClosePanel('browser')
  }), [scope.accountId, sessionId, onOpenPanel, onClosePanel])
  useEffect(() => {
    void host.browser.reportBuiltinVisibility?.(scope, browserActive).catch(() => {})
  }, [scope, browserActive])
  const replaceSurface = (from: WorkbenchTool, to: WorkbenchTool) => {
    onReplacePanel(from, to)
    if (to === 'terminal' && from !== 'terminal') { const entry = clientTerminals.session(scope); void entry.firstOpen().catch(error => entry.report(error)) }
  }
  const openPreview = (nodeId?: string) => {
    if (deck && requestDeliveryPreview()) return
    setPreviewNodeId(nodeId)
    setResearchHold(false)
    replaceSurface('canvas', 'browser')
  }
  const showCanvas = () => onOpenPanel('canvas')
  const surfaceNavigation = (current: WorkbenchTool) => <DesignSurfaceNavigation active={current === 'canvas' ? 'canvas' : current} deck={deck} changeCount={changeCount} terminalAvailable={Boolean(terminalAvailable)}
    browser={embeddedBrowser}
    onCanvas={() => replaceSurface(current, 'canvas')} onBrowser={() => replaceSurface(current, 'browser')} onPreview={() => replaceSurface(current, 'browser')}
    onWorkspace={tab => replaceSurface(current, tab)} />
  const renderSurfaceNavigation = (action: DeliveryPreviewAction) => <DesignSurfaceNavigation active="canvas" deck={deck} changeCount={changeCount} previewAction={action} terminalAvailable={Boolean(terminalAvailable)}
    browser={embeddedBrowser}
    onCanvas={() => replaceSurface('canvas', 'canvas')} onBrowser={() => replaceSurface('canvas', 'browser')} onPreview={() => { action.onClick(); replaceSurface('canvas', 'browser') }}
    onWorkspace={tab => replaceSurface('canvas', tab)} />
  const canvas = isValidElement(children) ? cloneElement(children, { onPreview: openPreview, onClose: () => onClosePanel('canvas'), ...(deck ? { renderSurfaceNavigation } : {}) } as Record<string, unknown>) : children
  return <div className="design-session-canvas is-workbench" hidden={!panels.length}>
    <WorkbenchPanels key={JSON.stringify(scope)} scope={scope} panels={panels} onClose={onClosePanel} onReorder={onReorder} renderPanel={(tool, active) => {
      const close = <button type="button" className="design-tool-close" aria-label="关闭" title="关闭" onClick={() => onClosePanel(tool)}><svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3.5 3.5 7 7m0-7-7 7" /></svg></button>
      if (tool === 'canvas') return <div className="design-surface-pane">{!deck && <div className="design-surface-switch">{surfaceNavigation('canvas')}</div>}{canvas}</div>
      if (tool !== 'browser') return <div className="design-surface-pane"><div className="design-tool-row">{surfaceNavigation(tool)}{close}</div>{workspace?.(tool, active)}</div>
      return <div className={`design-surface-pane ${preview ? 'is-preview' : 'is-browser'}`}>
        {researchHold ? <BrowserPane scope={scope} active={active} navigation={null} variant="design" onShowCanvas={showCanvas} navigationOnly={deck} surfaceNavigation={surfaceNavigation('browser')} onClosePanel={() => onClosePanel('browser')} />
          : preview ? <DesignBrowserSurface scope={scope} {...preview} focusedNodeId={previewNodeId} active={active} navigation={navigation} onShowCanvas={showCanvas} navigationOnly={deck} surfaceNavigation={surfaceNavigation('browser')} onClosePanel={() => onClosePanel('browser')} />
          : <BrowserPane scope={scope} active={active} navigation={navigation} variant="design" onShowCanvas={showCanvas} navigationOnly={deck} surfaceNavigation={surfaceNavigation('browser')} onClosePanel={() => onClosePanel('browser')} />}
      </div>
    }} />
  </div>
}
