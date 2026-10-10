import { useCallback, useMemo } from 'react'
import { useMatch } from 'react-router'
import type { SessionFileChange } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'
import { EMPTY_WORKSPACE, useWorkspacePanel, type BrowserBackend, type FileMode, type WorkspaceTab } from '@/features/workspace/store'

// 四个工作区入口按账号与会话隔离；对话中的摘要不依赖右栏是否打开。
// 返回的回调按账号和会话记忆，页面把它们传给 memo 过的消息行时不会引起无谓重渲染。
export function useContextPanel() {
  const match = useMatch('/sessions/:id')
  const sessionId = match?.params.id
  const accountId = useAuth((s) => s.account?.id) ?? ''
  const selected = useWorkspacePanel(s => s.scope)
  const isOpen = useWorkspacePanel(s => s.visible)
  const view = useWorkspacePanel(s => sessionId ? s.views[`${accountId}:${sessionId}`] ?? EMPTY_WORKSPACE : EMPTY_WORKSPACE)
  const open = useWorkspacePanel(s => s.show)
  const close = useWorkspacePanel(s => s.close)
  const available = Boolean(sessionId)
  const visible = Boolean(available && isOpen && selected?.sessionId === sessionId && selected?.accountId === accountId)
  const scope = useMemo(() => ({ accountId, sessionId: sessionId ?? '' }), [accountId, sessionId])
  const show = useCallback((tab?: WorkspaceTab) => {
    if (sessionId) open(scope, tab)
  }, [sessionId, scope, open])
  const toggle = useCallback(() => (visible ? close() : show()), [visible, close, show])
  const openFile = useCallback((file: SessionFileChange, mode: FileMode = 'content') => {
    if (sessionId) useWorkspacePanel.getState().selectFile(scope, { source: 'session', path: file.path, toolCallId: file.toolCallId, messageId: file.messageId, mode })
  }, [sessionId, scope])
  const openWorkspaceFile = useCallback((path: string, options?: { mode?: FileMode; label?: string }) => {
    if (sessionId) useWorkspacePanel.getState().selectFile(scope, { source: 'workspace', path, mode: options?.mode ?? 'preview', ...(options?.label ? { label: options.label } : {}) })
  }, [sessionId, scope])
  const showBrowser = useCallback((backend: BrowserBackend = 'personal') => {
    if (sessionId) useWorkspacePanel.getState().selectBrowser(scope, backend)
  }, [sessionId, scope])
  const openBrowser = useCallback((url: string) => { if (sessionId) useWorkspacePanel.getState().browse(scope, url) }, [sessionId, scope])
  const restore = useCallback(() => { if (sessionId) useWorkspacePanel.getState().restore(scope) }, [sessionId, scope])
  return { available, visible, scope, view, toggle, show, showBrowser, openFile, openWorkspaceFile, openBrowser, restore, hide: close }
}
