import { cloneElement, isValidElement, useEffect, useRef, useState, type ReactNode } from 'react'
import { readSessionUiState, writeSessionUiState, type SessionSurface } from '@/shared/session-ui-state'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import type { CanvasNode } from '@monkeyai/protocol'
import { host } from '@/services/host'
import { onDesignNotification } from '@/services/design'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { useSessions } from '@/features/sessions/store'
import { BrowserPane } from '@/features/workspace/BrowserPane'
import { claimEmbeddedBrowser, releaseEmbeddedBrowser } from '@/features/workspace/embedded-browser-lease'
import { DesignBrowserSurface } from './DesignBrowserSurface'
import '@/features/workspace/workspace.css'

export type DesignSurface = 'canvas' | 'browser'

export function DesignSessionCanvas({ sessionId, scope, navigation, preview, chatCollapsed = false, onExpandChat, children }: {
  sessionId: string
  scope: WorkspaceScope
  navigation: { id: number; url: string } | null
  preview?: { designPath: string; nodes: CanvasNode[]; focusedNodeId?: string; revision?: number; deck: boolean }
  chatCollapsed?: boolean
  onExpandChat?(): void
  children: ReactNode
}) {
  const [surface, setSurface] = useState<DesignSurface>(() => readSessionUiState(sessionId).designSurface ?? 'canvas')
  const [researchHold, setResearchHold] = useState(false)
  const [previewNodeId, setPreviewNodeId] = useState<string>()
  const previousCanvasRevision = useRef(preview?.revision)
  const leaseId = `canvas:${sessionId}`
  const showsCanvas = Boolean(preview)
  // 设计能力推来的画布改动（Agent 或别的窗口）、评审结果与设计状态。
  // 通知流断开又接上（runtime 或设计能力重启、连接闪断）时，断开期间的改动没推过来：补读这个会话的画布与设计状态，把选区交回去
  useEffect(() => onDesignNotification({
    canvasChanged: value => useDesignCanvas.getState().changed(value),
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
    if (saved === 'browser') claimEmbeddedBrowser(leaseId)
    setResearchHold(false)
    setPreviewNodeId(undefined)
    return () => releaseEmbeddedBrowser(leaseId)
  }, [leaseId, sessionId])
  const show = (next: DesignSurface, nodeId?: string) => {
    if (nodeId) setPreviewNodeId(nodeId)
    if (next === 'browser') claimEmbeddedBrowser(leaseId)
    else releaseEmbeddedBrowser(leaseId)
    setSurface(next)
    writeSessionUiState(sessionId, { designSurface: next satisfies SessionSurface })
  }
  useEffect(() => host.browser.onResearch?.(target => {
    if (target.accountId !== scope.accountId || target.sessionId !== sessionId) return
    if (target.phase === 'done') {
      setResearchHold(false)
      show('canvas')
      return
    }
    if (!/^https?:/i.test(target.url)) return
    setResearchHold(true)
    show('browser')
  }), [scope.accountId, sessionId])
  useEffect(() => host.browser.onBuiltinVisibility?.(target => {
    if (target.accountId !== scope.accountId || target.sessionId !== sessionId) return
    if (target.visible) setResearchHold(true)
    show(target.visible ? 'browser' : 'canvas')
  }), [scope.accountId, sessionId])
  useEffect(() => {
    void host.browser.reportBuiltinVisibility?.(scope, surface === 'browser').catch(() => {})
  }, [scope, surface])
  useEffect(() => {
    const previous = previousCanvasRevision.current
    previousCanvasRevision.current = preview?.revision
    if (preview?.revision === undefined || preview.revision === previous) return
    setResearchHold(false)
    show('canvas')
  }, [preview?.revision])
  const canvas = isValidElement(children) ? cloneElement(children, { onPreview: (nodeId?: string) => { setResearchHold(false); show('browser', nodeId) } } as Record<string, unknown>) : children
  return (
    <div className="design-session-canvas">
      <div className="design-surface-switch">
        <button type="button" aria-pressed="false" aria-label={surface === 'canvas' ? '浏览器' : '画布'} title={surface === 'canvas' ? '浏览器' : '画布'} onClick={() => show(surface === 'canvas' ? 'browser' : 'canvas')}>
          {surface === 'canvas' ? <GlobeIcon /> : <CanvasIcon />}
          {surface === 'canvas' ? '浏览器' : '画布'}
        </button>
      </div>
      <div className="design-surface-pane" hidden={surface !== 'canvas'}>{canvas}</div>
      <div className={`design-surface-pane ${showsCanvas ? 'is-preview' : 'is-browser'}`} hidden={surface !== 'browser'}>
        {surface === 'browser' && researchHold ? <BrowserPane scope={scope} active navigation={null} variant="design" onShowCanvas={() => show('canvas')} /> : showsCanvas && preview ? <DesignBrowserSurface scope={scope} {...preview} focusedNodeId={previewNodeId ?? preview.focusedNodeId} active={surface === 'browser'} navigation={navigation} onShowCanvas={() => show('canvas')} /> : <BrowserPane scope={scope} active={surface === 'browser'} navigation={navigation} variant="design" onShowCanvas={() => show('canvas')} />}
      </div>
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

function CanvasIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.75" y="2.75" width="10.5" height="10.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  )
}

function GlobeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.25" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <ellipse cx="8" cy="8" rx="2.35" ry="5.25" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M2.75 8h10.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  )
}


