/**
 * [INPUT]: 依赖 Zustand、宿主能力、WorkspaceScope、设备文件引用及会话界面偏好。
 * [OUTPUT]: 工作区状态、导航、工具能力判断与不落盘的改动数量；宿主关闭设计能力时不打开或恢复画布。只有显式打开工具才追加面板，画布内切换替换当前面板。打开目录和选择文件只改当前面板里的位置，不新开组件。排列方式按账号与会话保存，文件和目录保留来源。
 * [POS]: workspace 页签、文件选择和导航状态；按账号与会话隔离内存视图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import type { DeviceFileRef } from '@monkeyai/protocol'
import { host } from '@/services/host'
import type { FileOrigin } from '@/shared/workspace-reference'
import type { FilePosition } from '@/shared/markdown/file-reference'
import { readSessionUiState, writeSessionUiState, type WorkbenchLayout, type WorkbenchTool } from '@/shared/session-ui-state'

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
  panels?: WorkbenchTool[]
  layout?: WorkbenchLayout
  files: FileSelection | null
  changes: FileSelection | null
  directory: string
  directoryOrigin?: FileOrigin
  changesSource: ChangesSource
  changeCount?: number | null
  browserBackend: BrowserBackend
  navigation: { id: number; url: string } | null
}
export const EMPTY_WORKSPACE: WorkspaceView = { tab: 'changes', files: null, changes: null, directory: '', changesSource: 'git', browserBackend: 'embedded', navigation: null }
const key = (scope: WorkspaceScope) => `${scope.accountId}:${scope.sessionId}`

export function supportsWorkbenchTool(tool: WorkbenchTool): boolean {
  return tool !== 'canvas' || host.features?.design !== false
}

/** 每个会话分别记住入口、文件选择；关闭面板不清除会话中的原生浏览器和 shell。 */
export const useWorkspacePanel = create<{
  visible: boolean
  scope: WorkspaceScope | null
  views: Record<string, WorkspaceView>
  show(scope: WorkspaceScope, tab?: WorkspaceTab): void
  close(): void
  showTool(scope: WorkspaceScope, tool: WorkbenchTool): void
  closeTool(scope: WorkspaceScope, tool: WorkbenchTool): void
  replaceTool(scope: WorkspaceScope, from: WorkbenchTool, to: WorkbenchTool): void
  reorder(scope: WorkspaceScope, panels: WorkbenchTool[]): void
  setLayout(scope: WorkspaceScope, layout: WorkbenchLayout): void
  /** 切回会话时恢复上次是否打开，不改写别的会话已经记住的开关。 */
  restore(scope: WorkspaceScope, design?: boolean): void
  selectFile(scope: WorkspaceScope, file: FileSelection): void
  fileMode(scope: WorkspaceScope, mode: FileMode, tab?: 'files' | 'changes'): void
  fileList(scope: WorkspaceScope, tab?: 'files' | 'changes'): void
  openDirectory(scope: WorkspaceScope, path: string, origin?: FileOrigin): void
  changeSource(scope: WorkspaceScope, source: ChangesSource): void
  setChangeCount(scope: WorkspaceScope, count: number | null): void
  selectBrowser(scope: WorkspaceScope, backend: BrowserBackend): void
  browse(scope: WorkspaceScope, url: string): void
}>((set, get) => {
  const save = (scope: WorkspaceScope, view: WorkspaceView) => {
    const next = { ...view, panels: view.panels?.filter(supportsWorkbenchTool) }
    const visible = Boolean(next.panels?.length)
    set(state => ({ visible, scope, views: { ...state.views, [key(scope)]: next } }))
    const state = { workspaceOpen: visible, workspaceTab: next.tab, browserBackend: next.browserBackend, ...(next.navigation?.url ? { browserUrl: next.navigation.url } : {}) }
    writeSessionUiState(key(scope), { ...state, workbenchPanels: next.panels ?? [], ...(next.layout ? { workbenchLayout: next.layout } : {}) })
  }
  const patch = (scope: WorkspaceScope, change: Partial<WorkspaceView>) =>
    save(scope, { ...EMPTY_WORKSPACE, ...get().views[key(scope)], ...change })
  const openTool = (scope: WorkspaceScope, tool: WorkbenchTool, change: Partial<WorkspaceView> = {}) => {
    if (!supportsWorkbenchTool(tool)) return
    const view = get().views[key(scope)]
    const panels = view?.panels ?? []
    save(scope, { ...EMPTY_WORKSPACE, ...view, ...change, panels: panels.includes(tool) ? panels : [...panels, tool] })
  }
  const setPanels = (scope: WorkspaceScope, panels: WorkbenchTool[]) =>
    save(scope, { ...EMPTY_WORKSPACE, ...get().views[key(scope)], panels })
  return {
    visible: false,
    scope: null,
    views: {},
    show: (scope, tab) => { if (tab) openTool(scope, tab, { tab }); else patch(scope, {}) },
    close: () => {
      const scope = get().scope
      if (scope) setPanels(scope, [])
      else set({ visible: false })
    },
    showTool: (scope, tool) => { if (tool === 'canvas') openTool(scope, tool); else openTool(scope, tool, { tab: tool }) },
    closeTool: (scope, tool) => setPanels(scope, (get().views[key(scope)]?.panels ?? []).filter(id => id !== tool)),
    replaceTool: (scope, from, to) => {
      if (from === to || !supportsWorkbenchTool(to)) return
      const view = get().views[key(scope)]
      const panels = view?.panels ?? []
      const next = panels.includes(to) ? panels.filter(id => id !== from) : panels.map(id => id === from ? to : id)
      const unique = [...new Set(next)]
      if (!unique.length || unique.join() === panels.join()) return
      save(scope, { ...EMPTY_WORKSPACE, ...view, ...(to === 'canvas' ? {} : { tab: to }), panels: unique })
    },
    reorder: (scope, panels) => {
      const current = get().views[key(scope)]?.panels ?? []
      if (panels.length === current.length && new Set(panels).size === current.length && panels.every(id => current.includes(id))) setPanels(scope, panels)
    },
    setLayout: (scope, layout) => save(scope, { ...EMPTY_WORKSPACE, ...get().views[key(scope)], layout }),
    restore: (scope, design = false) => {
      const scoped = readSessionUiState(key(scope))
      const saved = scoped.workbenchPanels ? scoped : readSessionUiState(scope.sessionId)
      const existing = get().views[key(scope)]
      const panels = existing?.panels ?? saved.workbenchPanels ?? [
        ...(design ? ['canvas' as const] : []),
        ...(saved.workspaceOpen ? [saved.workspaceTab ?? 'changes'] : []),
      ]
      save(scope, { ...EMPTY_WORKSPACE, ...(saved.workbenchLayout ? { layout: saved.workbenchLayout } : {}), ...(saved.workspaceTab ? { tab: saved.workspaceTab } : {}), ...(saved.browserBackend ? { browserBackend: saved.browserBackend } : {}), ...existing, panels,
        ...(!existing?.navigation && panels.includes('browser') && saved.browserBackend === 'embedded' && saved.browserUrl ? { navigation: { id: 1, url: saved.browserUrl } } : {}),
      })
    },
    selectFile: (scope, file) => {
      const tab = file.source === 'workspace' ? 'files' : 'changes'
      patch(scope, { tab, [tab]: file, ...(file.source === 'workspace' ? {} : { changesSource: file.source }) })
    },
    fileMode: (scope, mode, target) => {
      const view = get().views[key(scope)]
      const tab = target ?? view?.tab
      if (tab !== 'files' && tab !== 'changes') return
      const file = view?.[tab]
      if (file) patch(scope, { tab, [tab]: { ...file, mode } })
    },
    fileList: (scope, target) => {
      const tab = target ?? get().views[key(scope)]?.tab
      if (tab === 'files' || tab === 'changes') patch(scope, { tab, [tab]: null })
    },
    openDirectory: (scope, path, origin) => patch(scope, { tab: 'files', directory: path, directoryOrigin: origin, files: null }),
    changeSource: (scope, source) => patch(scope, { tab: 'changes', changesSource: source, changes: null }),
    setChangeCount: (scope, changeCount) => set(state => {
      const view = state.views[key(scope)]
      return view?.changeCount === changeCount ? state : { views: { ...state.views, [key(scope)]: { ...EMPTY_WORKSPACE, ...view, changeCount } } }
    }),
    selectBrowser: (scope, browserBackend) => patch(scope, { tab: 'browser', browserBackend }),
    browse: (scope, url) => patch(scope, { tab: 'browser', browserBackend: 'embedded', navigation: { id: (get().views[key(scope)]?.navigation?.id ?? 0) + 1, url } }),
  }
})
