import { create } from 'zustand'
import type { WorkspaceScope } from '@monkeyai/host-bridge'

export type WorkspaceTab = 'browser' | 'terminal' | 'files' | 'changes'
export type BrowserBackend = 'personal' | 'embedded'
export type FileMode = 'preview' | 'content' | 'changes'
export type ChangesSource = 'git' | 'session'
export interface FileSelection {
  source: 'workspace' | 'session' | 'git'
  path: string
  toolCallId?: string
  messageId?: string
  mode: FileMode
  /** 展示名（如附件的原始文件名）；不给就用磁盘上的文件名 */
  label?: string
}
export interface WorkspaceView {
  tab: WorkspaceTab
  files: FileSelection | null
  changes: FileSelection | null
  directory: string
  changesSource: ChangesSource
  browserBackend: BrowserBackend
  navigation: { id: number; url: string } | null
}
export const EMPTY_WORKSPACE: WorkspaceView = { tab: 'changes', files: null, changes: null, directory: '', changesSource: 'git', browserBackend: 'personal', navigation: null }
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
  openDirectory(scope: WorkspaceScope, path: string): void
  changeSource(scope: WorkspaceScope, source: ChangesSource): void
  selectBrowser(scope: WorkspaceScope, backend: BrowserBackend): void
  browse(scope: WorkspaceScope, url: string): void
}>((set, get) => {
  const update = (scope: WorkspaceScope, change: Partial<WorkspaceView>) =>
    set((state) => ({ visible: true, scope, views: { ...state.views, [key(scope)]: { ...EMPTY_WORKSPACE, ...state.views[key(scope)], ...change } } }))
  return {
    visible: false,
    scope: null,
    views: {},
    show: (scope, tab) => update(scope, tab ? { tab } : {}),
    close: () => set({ visible: false }),
    selectFile: (scope, file) => {
      const tab = file.source === 'workspace' ? 'files' : 'changes'
      update(scope, { tab, [tab]: file, ...(file.source === 'workspace' ? {} : { changesSource: file.source }) })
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
    openDirectory: (scope, path) => update(scope, { tab: 'files', directory: path, files: null }),
    changeSource: (scope, source) => update(scope, { tab: 'changes', changesSource: source, changes: null }),
    selectBrowser: (scope, browserBackend) => update(scope, { tab: 'browser', browserBackend }),
    browse: (scope, url) => update(scope, { tab: 'browser', browserBackend: 'embedded', navigation: { id: (get().views[key(scope)]?.navigation?.id ?? 0) + 1, url } }),
  }
})
