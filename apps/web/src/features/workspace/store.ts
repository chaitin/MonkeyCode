/**
 * [INPUT]: 依赖 Zustand、WorkspaceScope、设备文件引用及会话界面偏好。
 * [OUTPUT]: 工作区状态与导航；文件和目录可携带来源会话，源码保留行号。
 * [POS]: workspace 页签、文件选择和导航状态；按账号与会话隔离内存视图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import type { DeviceFileRef } from '@monkeyai/protocol'
import type { FileOrigin } from '@/shared/workspace-reference'
import type { FilePosition } from '@/shared/markdown/file-reference'
import { readSessionUiState, writeSessionUiState } from '@/shared/session-ui-state'

export type WorkspaceTab = 'browser' | 'terminal' | 'files' | 'changes'
export type BrowserBackend = 'personal' | 'embedded'
export type FileMode = 'preview' | 'content' | 'changes'
export type ChangesSource = 'git' | 'session'
export interface FileSelection {
  source: 'workspace' | 'session' | 'git'
  path: string
  fileRef?: DeviceFileRef
  toolCallId?: string
  messageId?: string
  mode: FileMode
  /** 展示名（如附件的原始文件名）；不给就用磁盘上的文件名 */
  label?: string
  origin?: FileOrigin
  position?: FilePosition
}
export interface WorkspaceView {
  tab: WorkspaceTab
  files: FileSelection | null
  changes: FileSelection | null
  directory: string
  directoryOrigin?: FileOrigin
  changesSource: ChangesSource
  browserBackend: BrowserBackend
  navigation: { id: number; url: string } | null
}
export const EMPTY_WORKSPACE: WorkspaceView = { tab: 'changes', files: null, changes: null, directory: '', changesSource: 'git', browserBackend: 'embedded', navigation: null }
const key = (scope: WorkspaceScope) => `${scope.accountId}:${scope.sessionId}`

/** 每个会话分别记住入口、文件选择；关闭面板不清除会话中的原生浏览器和 shell。 */
export const useWorkspacePanel = create<{
  visible: boolean
  scope: WorkspaceScope | null
  views: Record<string, WorkspaceView>
  show(scope: WorkspaceScope, tab?: WorkspaceTab): void
  close(): void
  /** 切回会话时恢复上次是否打开，不改写别的会话已经记住的开关。 */
  restore(scope: WorkspaceScope): void
  selectFile(scope: WorkspaceScope, file: FileSelection): void
  fileMode(scope: WorkspaceScope, mode: FileMode): void
  fileList(scope: WorkspaceScope): void
  openDirectory(scope: WorkspaceScope, path: string, origin?: FileOrigin): void
  changeSource(scope: WorkspaceScope, source: ChangesSource): void
  selectBrowser(scope: WorkspaceScope, backend: BrowserBackend): void
  browse(scope: WorkspaceScope, url: string): void
}>((set, get) => {
  const update = (scope: WorkspaceScope, change: Partial<WorkspaceView>) => {
    const next = { ...EMPTY_WORKSPACE, ...get().views[key(scope)], ...change }
    set((state) => ({ visible: true, scope, views: { ...state.views, [key(scope)]: next } }))
    writeSessionUiState(scope.sessionId, { workspaceOpen: true, workspaceTab: next.tab, browserBackend: next.browserBackend, ...(next.navigation?.url ? { browserUrl: next.navigation.url } : {}) })
  }
  return {
    visible: false,
    scope: null,
    views: {},
    show: (scope, tab) => update(scope, tab ? { tab } : {}),
    close: () => {
      const scope = get().scope
      set({ visible: false })
      if (scope) writeSessionUiState(scope.sessionId, { workspaceOpen: false })
    },
    restore: (scope) => {
      const saved = readSessionUiState(scope.sessionId)
      if (!saved.workspaceOpen) {
        if (get().scope?.sessionId !== scope.sessionId) set({ visible: false })
        return
      }
      const existing = get().views[key(scope)]
      update(scope, { ...(existing?.tab ? {} : saved.workspaceTab ? { tab: saved.workspaceTab } : {}), ...(existing?.browserBackend ? {} : saved.browserBackend ? { browserBackend: saved.browserBackend } : {}) })
      if (!existing?.navigation && saved.workspaceTab === 'browser' && saved.browserBackend === 'embedded' && saved.browserUrl) get().browse(scope, saved.browserUrl)
    },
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
    openDirectory: (scope, path, origin) => update(scope, { tab: 'files', directory: path, directoryOrigin: origin, files: null }),
    changeSource: (scope, source) => update(scope, { tab: 'changes', changesSource: source, changes: null }),
    selectBrowser: (scope, browserBackend) => update(scope, { tab: 'browser', browserBackend }),
    browse: (scope, url) => update(scope, { tab: 'browser', browserBackend: 'embedded', navigation: { id: (get().views[key(scope)]?.navigation?.id ?? 0) + 1, url } }),
  }
})
