/**
 * [INPUT]: 依赖设计画布、浏览器、工作区展示入口及会话界面状态。
 * [OUTPUT]: 各表面共用左上角导航；画布固定第一位、当前页面常驻第二位，其他入口悬浮展开，按实际文件设置预览选中态，切换保留编辑状态。
 * [POS]: 设计会话主展示区；文件展示期间停用画布浏览器并释放原生视图占用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { cloneElement, isValidElement, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { readSessionUiState, writeSessionUiState, type SessionSurface } from '@/shared/session-ui-state'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import type { CanvasNode } from '@monkeyai/protocol'
import { host } from '@/services/host'
import { onDesignNotification } from '@/services/design'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { useSessions } from '@/features/sessions/store'
import { BrowserPane } from '@/features/workspace/BrowserPane'
import { DesignSurfaceNavigation, type DeliveryPreviewAction } from '@/features/workspace/DesignSurfaceNavigation'
import type { FileSelection, WorkspaceTab } from '@/features/workspace/store'
import { clientTerminals } from '@/services/terminal/index.ts'
import { claimEmbeddedBrowser, releaseEmbeddedBrowser } from '@/features/workspace/embedded-browser-lease'
import { requestDeliveryPreview } from '@/features/design-canvas/delivery-preview'
import { DesignBrowserSurface } from './DesignBrowserSurface'
import '@/features/workspace/workspace.css'

export type DesignSurface = 'canvas' | 'browser'

export function DesignSessionCanvas({ sessionId, scope, navigation, preview, deck = Boolean(preview?.deck), workspace, workspaceTab = 'files', workspaceFile, onShowWorkspace, onCloseWorkspace, chatCollapsed = false, onExpandChat, children }: {
  sessionId: string
  scope: WorkspaceScope
  navigation: { id: number; url: string } | null
  preview?: { designPath: string; nodes: CanvasNode[]; focusedNodeId?: string; revision?: number; deck: boolean }
  deck?: boolean
  workspace?: (navigation: ReactNode) => ReactNode
  workspaceTab?: WorkspaceTab
  workspaceFile?: FileSelection | null
  onShowWorkspace?(tab: WorkspaceTab): void
  onCloseWorkspace?(): void
  chatCollapsed?: boolean
  onExpandChat?(): void
  children: ReactNode
}) {
  const [surface, setSurface] = useState<DesignSurface>(() => readSessionUiState(sessionId).designSurface ?? 'canvas')
  const [researchHold, setResearchHold] = useState(false)
  const [previewNodeId, setPreviewNodeId] = useState<string>()
  const leaseId = `canvas:${sessionId}`
  const showsCanvas = Boolean(preview)
  const workspaceOpen = Boolean(workspace)
  const browserActive = surface === 'browser' && !workspaceOpen
  const terminalAvailable = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  // 设计能力推来的画布改动（Agent 或别的窗口）、评审结果与设计状态。
  // 通知流断开又接上（runtime 或设计能力重启、连接闪断）时，断开期间的改动没推过来：补读这个会话的画布与设计状态，把选区交回去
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
  useEffect(() => {
    const saved = readSessionUiState(sessionId).designSurface === 'browser' ? 'browser' : 'canvas'
    setSurface(saved)
    setResearchHold(false)
    setPreviewNodeId(undefined)
  }, [leaseId, sessionId])
  useEffect(() => {
    if (browserActive) claimEmbeddedBrowser(leaseId)
    else releaseEmbeddedBrowser(leaseId)
    return () => releaseEmbeddedBrowser(leaseId)
  }, [browserActive, leaseId])
  const show = (next: DesignSurface, nodeId?: string) => {
    if (next === 'browser') setPreviewNodeId(nodeId)
    setSurface(next)
    writeSessionUiState(sessionId, { designSurface: next satisfies SessionSurface })
  }
  useEffect(() => host.browser.onResearch?.(target => {
    if (target.accountId !== scope.accountId || target.sessionId !== sessionId) return
    if (target.phase === 'done') return
    if (!/^https?:/i.test(target.url)) return
    // 检索通知可能晚于用户关闭到达，只更新内容模式，不改变面板开关。
    setResearchHold(true)
  }), [scope.accountId, sessionId])
  useEffect(() => host.browser.onBuiltinVisibility?.(target => {
    if (target.accountId !== scope.accountId || target.sessionId !== sessionId) return
    if (target.visible) setResearchHold(true)
    show(target.visible ? 'browser' : 'canvas')
  }), [scope.accountId, sessionId])
  useEffect(() => {
    if (workspaceOpen) return
    void host.browser.reportBuiltinVisibility?.(scope, browserActive).catch(() => {})
  }, [scope, browserActive, workspaceOpen])
  const openPreview = (nodeId?: string) => {
    if (deck && requestDeliveryPreview()) return
    setResearchHold(false)
    show('browser', nodeId)
  }
  const showCanvas = () => { show('canvas'); onCloseWorkspace?.() }
  const renderSurfaceNavigation = (previewAction?: DeliveryPreviewAction) => <DesignSurfaceNavigation active={workspaceOpen ? workspaceTab : surface} deck={deck}
    previewActive={deck && workspaceOpen && workspaceTab === 'files' && workspaceFile?.mode === 'preview' && /\.pptx$/i.test(workspaceFile.path)} previewAction={previewAction} onPreview={openPreview} terminalAvailable={Boolean(terminalAvailable)}
    onCanvas={showCanvas} onBrowser={() => { onCloseWorkspace?.(); show('browser') }}
    onWorkspace={onShowWorkspace ? tab => {
      onShowWorkspace(tab)
      if (tab === 'terminal') { const entry = clientTerminals.session(scope); void entry.firstOpen().catch(error => entry.report(error)) }
    } : undefined} />
  const surfaceNavigation = renderSurfaceNavigation()
  const canvas = isValidElement(children) ? cloneElement(children, { onPreview: openPreview, ...(deck ? { renderSurfaceNavigation } : {}) } as Record<string, unknown>) : children
  return (
    <div className="design-session-canvas">
      {!deck && <div className="design-surface-switch" hidden={workspaceOpen || browserActive}>{surfaceNavigation}</div>}
      <div className="design-surface-pane" hidden={surface !== 'canvas' || workspaceOpen}>{canvas}</div>
      <div className={`design-surface-pane ${showsCanvas ? 'is-preview' : 'is-browser'}`} hidden={!browserActive}>
        {surface === 'browser' && researchHold ? <BrowserPane scope={scope} active={browserActive} navigation={null} variant="design" onShowCanvas={showCanvas} surfaceNavigation={surfaceNavigation} navigationOnly={deck} /> : showsCanvas && preview ? <DesignBrowserSurface scope={scope} {...preview} focusedNodeId={previewNodeId} active={browserActive} navigation={navigation} onShowCanvas={showCanvas} surfaceNavigation={surfaceNavigation} navigationOnly={deck} /> : <BrowserPane scope={scope} active={browserActive} navigation={navigation} variant="design" onShowCanvas={showCanvas} surfaceNavigation={surfaceNavigation} navigationOnly={deck} />}
      </div>
      {workspace && <div className="design-surface-pane is-workspace">{workspace(surfaceNavigation)}</div>}
      {chatCollapsed && <button type="button" className="design-chat-reveal" aria-expanded={false} aria-controls="design-session-chat" title="展开对话" aria-label="展开对话" onClick={onExpandChat}>
        <ChatIcon />
      </button>}
    </div>
  )
}

function ChatIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.2 3.4h9.6a1.4 1.4 0 0 1 1.4 1.4v5.1a1.4 1.4 0 0 1-1.4 1.4H7.2L4.4 13.4v-2.1H3.2a1.4 1.4 0 0 1-1.4-1.4V4.8a1.4 1.4 0 0 1 1.4-1.4Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  )
}
