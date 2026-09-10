import { useMatch } from 'react-router'
import type { SessionFileChange } from '@monkeyai/protocol'
import { useAuth } from '@/features/auth/store'
import { EMPTY_WORKSPACE, useWorkspacePanel, type FileMode, type WorkspaceTab } from '@/features/workspace/store'

// 四个工作区入口按账号与会话隔离；对话中的摘要不依赖右栏是否打开。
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
  const scope = { accountId, sessionId: sessionId ?? '' }
  const show = (tab?: WorkspaceTab) => {
    if (sessionId) open(scope, tab)
  }
  return {
    available,
    visible,
    scope,
    view,
    toggle: () => (visible ? close() : show()),
    show,
    openFile: (file: SessionFileChange, mode: FileMode = 'content') => {
      if (sessionId) useWorkspacePanel.getState().selectFile(scope, { source: 'session', path: file.path, toolCallId: file.toolCallId, messageId: file.messageId, mode })
    },
    openBrowser: (url: string) => { if (sessionId) useWorkspacePanel.getState().browse(scope, url) },
    hide: close,
  }
}
