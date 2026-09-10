import { create } from 'zustand'
import type { WorkspaceScope } from '@monkeyai/host-bridge'

export type WorkspaceTab = 'browser' | 'terminal' | 'files' | 'changes'
export type FileMode = 'preview' | 'content' | 'changes'
export interface FileSelection {
  source: 'workspace' | 'session' | 'git'
  path: string
  toolCallId?: string
  messageId?: string
  mode: FileMode
}
export interface WorkspaceView {
  tab: WorkspaceTab
  files: FileSelection | null
  changes: FileSelection | null
  navigation: { id: number; url: string } | null
}
export const EMPTY_WORKSPACE: WorkspaceView = { tab: 'changes', files: null, changes: null, navigation: null }
const key = (scope: WorkspaceScope) => `${scope.accountId}:${scope.sessionId}`

/** 每个会话分别记住入口、文件选择；关闭面板不清除会话中的原生浏览器和 shell。 */
export const useWorkspacePanel = create<{
  visible: boolean
  scope: WorkspaceScope | null
  views: Record<string, WorkspaceView>
  show(scope: WorkspaceScope, tab?: WorkspaceTab): void
  close(): void
  selectFile(scope: WorkspaceScope, file: FileSelection): void
  fileMode(scope: WorkspaceScope, mode: FileMode): void
  fileList(scope: WorkspaceScope): void
  browse(scope: WorkspaceScope, url: string): void
}>((set, get) => {
  const update = (scope: WorkspaceScope, change: Partial<WorkspaceView>) =>
    set((state) => ({ visible: true, scope, views: { ...state.views, [key(scope)]: { ...(state.views[key(scope)] ?? EMPTY_WORKSPACE), ...change } } }))
  return {
    visible: false,
    scope: null,
    views: {},
    show: (scope, tab) => update(scope, tab ? { tab } : {}),
    close: () => set({ visible: false }),
    selectFile: (scope, file) => {
      const tab = file.source === 'workspace' ? 'files' : 'changes'
      update(scope, { tab, [tab]: file })
    },
    fileMode: (scope, mode) => {
      const view = get().views[key(scope)]
      const tab = view?.tab
      if (tab !== 'files' && tab !== 'changes') return
      const file = view[tab]
      if (file) update(scope, { [tab]: { ...file, mode } })
    },
    fileList: (scope) => {
      const tab = get().views[key(scope)]?.tab
      if (tab === 'files' || tab === 'changes') update(scope, { [tab]: null })
    },
    browse: (scope, url) => update(scope, { tab: 'browser', navigation: { id: (get().views[key(scope)]?.navigation?.id ?? 0) + 1, url } }),
  }
})
