import { useEffect, useState, type ReactNode } from 'react'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { BrowserPane } from '@/features/workspace/BrowserPane'
import { claimEmbeddedBrowser, releaseEmbeddedBrowser } from '@/features/workspace/embedded-browser-lease'
import '@/features/workspace/workspace.css'

export type DesignSurface = 'canvas' | 'browser'

export function DesignSessionCanvas({ sessionId, scope, navigation, chatCollapsed = false, onExpandChat, children }: {
  sessionId: string
  scope: WorkspaceScope
  navigation: { id: number; url: string } | null
  chatCollapsed?: boolean
  onExpandChat?(): void
  children: ReactNode
}) {
  const [surface, setSurface] = useState<DesignSurface>('canvas')
  const leaseId = `canvas:${sessionId}`
  useEffect(() => {
    setSurface('canvas')
    return () => releaseEmbeddedBrowser(leaseId)
  }, [leaseId])
  const show = (next: DesignSurface) => {
    if (next === 'browser') claimEmbeddedBrowser(leaseId)
    else releaseEmbeddedBrowser(leaseId)
    setSurface(next)
  }
  return (
    <div className="design-session-canvas">
      <div className="design-surface-switch" role="tablist" aria-label="画布视图">
        <button type="button" role="tab" className="is-canvas" aria-selected={surface === 'canvas'} aria-pressed={surface === 'canvas'} aria-label="画布" title="画布" onClick={() => show('canvas')}>
          <CanvasIcon />
        </button>
        <button type="button" role="tab" aria-selected={surface === 'browser'} aria-pressed={surface === 'browser'} onClick={() => show('browser')}>
          <GlobeIcon />
          浏览器
        </button>
      </div>
      <div className="design-surface-pane" hidden={surface !== 'canvas'}>{children}</div>
      <div className="design-surface-pane is-browser" hidden={surface !== 'browser'}>
        <BrowserPane scope={scope} active={surface === 'browser'} navigation={navigation} />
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
