/**
 * [INPUT]: 依赖 WorkbenchTools、WorkspacePanel、画布内容、浏览器及显式工具开关。
 * [OUTPUT]: 为所有会话装配同一棵工具树，启用画布不重挂文件、变更和终端；PPT 实时预览操作注入共用页头，全部关闭时隐藏工具区并保留内容。
 * [POS]: SessionPage 的工具组合层；设计能力只扩展画布和浏览器内容；只在浏览器可见时持有原生浏览器，保留设计通知与重同步，检索不抢面板开关。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { cloneElement, isValidElement, useEffect, useState, type ReactNode } from 'react'
import type { WorkbenchTool } from '@/shared/session-ui-state'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import type { CanvasNode, SessionFileChange } from '@monkeyai/protocol'
import { host, windowTarget } from '@/services/host'
import { onDesignNotification } from '@/services/design'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { useSessions } from '@/features/sessions/store'
import { BrowserPane } from '@/features/workspace/BrowserPane'
import { WorkbenchTools } from '@/features/workspace/WorkbenchTools'
import { WorkspacePanel } from '@/features/workspace/WorkspacePanel'
import { WorkspaceCanvasEntry } from '@/features/workspace/WorkspaceCanvasEntry'
import { BrowserControlPanel } from '@/features/browser-control/BrowserControl'
import { claimEmbeddedBrowser, releaseEmbeddedBrowser } from '@/features/workspace/embedded-browser-lease'
import { requestDeliveryPreview } from '@/features/design-canvas/delivery-preview'
import { DesignBrowserSurface } from './DesignBrowserSurface'
import '@/features/workspace/workspace.css'

export function SessionTools({ sessionId, scope, navigation, preview, deck = Boolean(preview?.deck), panels, onOpenPanel, onReplacePanel, onClosePanel, onReorder, cwd, files, canvasDisabled, onEnableCanvas, design = false, children }: {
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
  cwd?: string
  files?: SessionFileChange[]
  canvasDisabled?: boolean
  onEnableCanvas?(): Promise<void>
  design?: boolean
  children?: ReactNode
}) {
  const [researchHold, setResearchHold] = useState(false)
  // 设计预览需要应用内视图；鸿蒙仅保留普通工具里的个人浏览器。
  const embeddedBrowser = host.platform !== 'ohos'
  const [previewNodeId, setPreviewNodeId] = useState<string>()
  const leaseId = `canvas:${sessionId}`
  const browserActive = design && embeddedBrowser && panels.includes('browser')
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
    if (browserActive) claimEmbeddedBrowser(leaseId)
    else releaseEmbeddedBrowser(leaseId)
    return () => releaseEmbeddedBrowser(leaseId)
  }, [browserActive, leaseId])
  useEffect(() => design ? host.browser.onResearch?.(target => {
    if (target.accountId !== scope.accountId || target.sessionId !== sessionId || target.phase === 'done' || !/^https?:/i.test(target.url)) return
    setResearchHold(true)
  }) : undefined, [design, scope.accountId, sessionId])
  useEffect(() => design ? host.browser.onBuiltinVisibility?.(target => {
    if (target.accountId !== scope.accountId || target.sessionId !== sessionId) return
    if (target.visible) { setResearchHold(true); onOpenPanel('browser') }
    else onClosePanel('browser')
  }) : undefined, [design, scope.accountId, sessionId, onOpenPanel, onClosePanel])
  useEffect(() => {
    if (!design) return
    void host.browser.reportBuiltinVisibility?.(scope, browserActive).catch(() => {})
  }, [design, scope, browserActive])
  const openPreview = (nodeId?: string) => {
    if (deck && requestDeliveryPreview()) return
    setPreviewNodeId(nodeId)
    setResearchHold(false)
    onReplacePanel('canvas', 'browser')
  }
  return <WorkbenchTools key={JSON.stringify(scope)} scope={scope} panels={panels} onReplace={onReplacePanel} onClose={onClosePanel} onReorder={onReorder} deck={deck} browser={!design || embeddedBrowser}
      renderCanvas={renderSurfaceNavigation => !design
        ? <WorkspaceCanvasEntry unavailable={windowTarget()?.transport === 'relay'} disabled={canvasDisabled || !onEnableCanvas} onEnable={onEnableCanvas ?? (async () => {})} />
        : <div className="design-surface-pane">{isValidElement(children)
        ? cloneElement(children, { onPreview: openPreview, ...(deck ? { renderSurfaceNavigation } : {}) } as Record<string, unknown>)
        : children}</div>}
      renderPanel={(tool, active) => {
        if (tool !== 'browser' || !design) return <WorkspacePanel cwd={cwd} files={files} fixedTab={tool} active={active} navigationOnly={deck}
          browserControl={host.features?.browserControl !== false && <BrowserControlPanel scope={scope} active={active && tool === 'browser'} />} />
        return <div className={`design-surface-pane ${preview ? 'is-preview' : 'is-browser'}`}>
          {researchHold ? <BrowserPane scope={scope} active={active} navigation={null} variant="design" navigationOnly={deck} />
            : preview ? <DesignBrowserSurface scope={scope} {...preview} focusedNodeId={previewNodeId} active={active} navigation={navigation} navigationOnly={deck} />
            : <BrowserPane scope={scope} active={active} navigation={navigation} variant="design" navigationOnly={deck} />}
        </div>
      }} />
}
