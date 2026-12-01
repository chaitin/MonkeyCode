/**
 * [INPUT]: 依赖 Zustand、宿主能力、WorkspaceScope、设备文件引用及会话界面偏好。
 * [OUTPUT]: 工作区状态、导航、工具能力判断及已有批注原网页的内存编辑请求，不重载页面；宿主关闭设计能力时不打开或恢复画布。只有显式打开工具才追加面板，目标工具已打开时交换位置，未打开时替换当前面板。打开目录和选择文件只改当前面板里的位置，不新开组件。排列方式按账号与会话保存，文件和目录保留来源；旧变更入口归一到文件，范围、目录开关与宽度按会话保存。外部打开文件默认显示工作区文件，树内选择保留显式筛选。
 * [POS]: workspace 页签、文件选择和导航状态；显式打开文件单独计次，不改变页签身份；本机 HTML 浏览保留源码选择与来源，并复用浏览器面板；按账号与会话隔离内存视图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import type { BrowserTarget, WorkspaceScope } from '@monkeyai/host-bridge'
import type { DeviceFileRef, SessionDeliverable } from '@monkeyai/protocol'
import { host } from '@/services/host'
import type { FileOrigin } from '@/shared/workspace-reference'
import type { FilePosition } from '@/shared/markdown/file-reference'
import { FILE_TREE_WIDTH, readSessionUiState, writeSessionUiState, type WorkbenchLayout, type WorkbenchTool, type SessionFileScope } from '@/shared/session-ui-state'

export type WorkspaceTab = 'browser' | 'terminal' | 'files' | 'changes'
export type BrowserBackend = 'personal' | 'embedded'
export type FileMode = 'preview' | 'content' | 'changes'
export type FileScope = SessionFileScope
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
export interface BrowserNavigation { id: number; url: string; file?: FileSelection }
/** 名称、阅读模式和定位行不是文件身份；历史版本与其他设备的同名文件不能混用。 */
export function fileTabKey(scope: WorkspaceScope, file: FileSelection) {
  const ref = file.fileRef
  return JSON.stringify([file.origin?.sessionId ?? scope.sessionId, file.path, ref && [ref.serverId, ref.userId, ref.machineId, ref.sessionId, ref.path], file.toolCallId, file.messageId])
}
export interface BrowserAnnotationEditRequest { requestId: string; id: string; itemId: string; tabId?: string }
export interface WorkspaceView {
  tab: WorkspaceTab
  panels?: WorkbenchTool[]
  layout?: WorkbenchLayout
  files: FileSelection | null
  fileOpenRevision?: number
  /** 仅保存在本窗口、当前账号和会话的内存中。 */
  fileTabs?: FileSelection[]
  /** 仅兼容迁移旧内存视图；新选择统一写入 files。 */
  changes?: FileSelection | null
  fileScope?: FileScope
  treeOpen?: boolean
  treeWidth?: number
  directory: string
  directoryOrigin?: FileOrigin
  deliverables?: readonly SessionDeliverable[]
  changesSource?: ChangesSource
  browserBackend: BrowserBackend
  navigation: BrowserNavigation | null
  /** 仅内存定位已有网页，不创建导航或持久化编辑命令。 */
  annotationBrowser?: { target: BrowserTarget; edit?: BrowserAnnotationEditRequest }
}
export const EMPTY_WORKSPACE: WorkspaceView = { tab: 'files', files: null, directory: '', fileScope: 'all', browserBackend: 'embedded', navigation: null }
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
  selectFile(scope: WorkspaceScope, file: FileSelection, fileScope?: FileScope): void
  closeFileTab(scope: WorkspaceScope, file: FileSelection): void
  setFileScope(scope: WorkspaceScope, fileScope: FileScope): void
  setTreeOpen(scope: WorkspaceScope, treeOpen: boolean): void
  setTreeWidth(scope: WorkspaceScope, treeWidth: number): void
  fileMode(scope: WorkspaceScope, mode: FileMode, tab?: 'files' | 'changes'): void
  fileList(scope: WorkspaceScope, tab?: 'files' | 'changes'): void
  openDirectory(scope: WorkspaceScope, path: string, origin?: FileOrigin, deliverables?: readonly SessionDeliverable[]): void
  selectBrowser(scope: WorkspaceScope, backend: BrowserBackend): void
  browse(scope: WorkspaceScope, url: string): void
  editAnnotation(scope: WorkspaceScope, target: BrowserTarget, id: string, itemId: string): void
  completeAnnotationEdit(scope: WorkspaceScope, requestId: string): void
  previewHtml(scope: WorkspaceScope, file: FileSelection, url: string): void
  leaveHtmlPreview(scope: WorkspaceScope): void
}>((set, get) => {
  const save = (scope: WorkspaceScope, view: WorkspaceView) => {
    const { changes, changesSource, ...current } = view
    const next: WorkspaceView = { ...current, tab: view.tab === 'changes' ? 'files' : view.tab, files: view.tab === 'changes' && changes ? changes : view.files, fileScope: view.tab === 'changes' ? changesSource ?? 'git' : view.fileScope ?? 'all', panels: view.panels ? [...new Set(view.panels.map(tool => tool === 'changes' ? 'files' as const : tool).filter(supportsWorkbenchTool))] : undefined }
    if (next.files && next.files !== get().views[key(scope)]?.files) {
      const selected = next.files, id = fileTabKey(scope, selected), tabs = next.fileTabs ?? []
      const index = tabs.findIndex(item => fileTabKey(scope, item) === id)
      if (index < 0) next.fileTabs = [...tabs, selected]
      else if (tabs[index] !== selected) next.fileTabs = tabs.map((item, i) => i === index ? selected : item)
    }
    const visible = Boolean(next.panels?.length)
    set(state => ({ visible, scope, views: { ...state.views, [key(scope)]: next } }))
    const state = { workspaceOpen: visible, workspaceTab: next.tab, workspaceFileScope: next.fileScope, workspaceFileTreeOpen: next.treeOpen, workspaceFileTreeWidth: next.treeWidth, browserBackend: next.browserBackend, ...(next.navigation?.url ? { browserUrl: next.navigation.url } : {}) }
    writeSessionUiState(key(scope), { ...state, workbenchPanels: next.panels ?? [], ...(next.layout ? { workbenchLayout: next.layout } : {}) })
  }
  const patch = (scope: WorkspaceScope, change: Partial<WorkspaceView>) =>
    save(scope, { ...EMPTY_WORKSPACE, ...get().views[key(scope)], ...change })
  const openTool = (scope: WorkspaceScope, tool: WorkbenchTool, change: Partial<WorkspaceView> = {}) => {
    if (tool === 'changes') tool = 'files'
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
    closeTool: (scope, tool) => setPanels(scope, (get().views[key(scope)]?.panels ?? []).filter(id => id !== (tool === 'changes' ? 'files' : tool))),
    replaceTool: (scope, from, to) => {
      if (from === 'changes') from = 'files'
      if (to === 'changes') to = 'files'
      if (!supportsWorkbenchTool(to)) return
      const view = get().views[key(scope)]
      const panels = view?.panels ?? []
      if (!panels.includes(from)) return
      if (from === to) {
        // 产物总览不另占一行导航；再次点文件页签即可回到来源目录。
        if (to === 'files' && view?.deliverables) get().openDirectory(scope, view.directory, view.directoryOrigin)
        return
      }
      // 目标已打开时交换位置，保留两边的唯一实例和内容。
      const next = panels.map(id => id === from ? to : id === to ? from : id)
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
        ...(saved.workspaceOpen ? [saved.workspaceTab ?? 'files'] : []),
      ]
      save(scope, { ...EMPTY_WORKSPACE, fileScope: saved.workspaceFileScope ?? 'all', treeOpen: saved.workspaceFileTreeOpen, treeWidth: saved.workspaceFileTreeWidth, ...(saved.workbenchLayout ? { layout: saved.workbenchLayout } : {}), ...(saved.workspaceTab ? { tab: saved.workspaceTab } : {}), ...(saved.browserBackend ? { browserBackend: saved.browserBackend } : {}), ...existing, panels,
        ...(!existing?.navigation && panels.includes('browser') && saved.browserBackend === 'embedded' && saved.browserUrl ? { navigation: { id: 1, url: saved.browserUrl } } : {}),
      })
    },
    selectFile: (scope, file, fileScope) => patch(scope, { tab: 'files', files: file, fileOpenRevision: (get().views[key(scope)]?.fileOpenRevision ?? 0) + (file.position ? 0 : 1), directoryOrigin: file.origin, fileScope: fileScope ?? 'all', deliverables: undefined }),
    closeFileTab: (scope, file) => {
      const view = get().views[key(scope)], tabs = view?.fileTabs ?? [], id = fileTabKey(scope, file)
      const index = tabs.findIndex(item => fileTabKey(scope, item) === id)
      if (index < 0) return
      const next = tabs[index + 1] ?? tabs[index - 1] ?? null
      patch(scope, { fileTabs: tabs.filter((_, i) => i !== index), ...(view.files && fileTabKey(scope, view.files) === id ? { files: next, directoryOrigin: next ? next.origin : view.directoryOrigin } : {}) })
    },
    fileMode: (scope, mode) => {
      const file = get().views[key(scope)]?.files
      if (file) patch(scope, { tab: 'files', files: { ...file, mode } })
    },
    fileList: scope => patch(scope, { tab: 'files', files: null }),
    openDirectory: (scope, path, origin, deliverables) => patch(scope, { tab: 'files', directory: path, directoryOrigin: origin, fileScope: 'all', treeOpen: true, files: null, deliverables }),
    setFileScope: (scope, fileScope) => patch(scope, { fileScope }),
    setTreeOpen: (scope, treeOpen) => patch(scope, { treeOpen }),
    setTreeWidth: (scope, treeWidth) => { if (Number.isFinite(treeWidth)) patch(scope, { treeWidth: Math.round(Math.max(FILE_TREE_WIDTH.min, Math.min(FILE_TREE_WIDTH.max, treeWidth))) }) },
    selectBrowser: (scope, browserBackend) => patch(scope, { tab: 'browser', browserBackend }),
    browse: (scope, url) => patch(scope, { annotationBrowser: undefined, tab: 'browser', browserBackend: 'embedded', navigation: { id: (get().views[key(scope)]?.navigation?.id ?? 0) + 1, url } }),
    editAnnotation: (scope, target, id, itemId) => {
      if (target.accountId !== scope.accountId) throw new Error('批注不属于当前账号')
      openTool(scope, 'browser', { tab: 'browser', browserBackend: 'embedded', annotationBrowser: { target, edit: { requestId: crypto.randomUUID(), id, itemId, tabId: target.tabId } } })
    },
    completeAnnotationEdit: (scope, requestId) => {
      const current = get().views[key(scope)]?.annotationBrowser
      if (current?.edit?.requestId === requestId) set(state => ({ views: { ...state.views, [key(scope)]: { ...state.views[key(scope)], annotationBrowser: { target: current.target } } } }))
    },
    leaveHtmlPreview: scope => {
      const view = get().views[key(scope)], navigation = view?.navigation
      if (view?.annotationBrowser || navigation?.file) patch(scope, { annotationBrowser: undefined, ...(navigation?.file ? { navigation: { id: navigation.id, url: navigation.url } } : {}) })
    },
    previewHtml: (scope, file, url) => {
      const view = get().views[key(scope)], panels = view?.panels ?? []
      const source: FileSelection = { ...file, mode: 'content' }
      save(scope, { ...EMPTY_WORKSPACE, ...view, annotationBrowser: undefined, tab: 'browser', browserBackend: 'embedded', files: source,
        navigation: { id: (view?.navigation?.id ?? 0) + 1, url, file: source },
        panels: panels.includes('browser') ? panels : panels.includes('files') ? panels.map(tool => tool === 'files' ? 'browser' : tool) : [...panels, 'browser'],
      })
    },
  }
})
