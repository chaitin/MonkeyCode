/**
 * [INPUT]: 依赖浏览器存储、会话标识和视图尺寸。
 * [OUTPUT]: 提供会话界面与布局缓存、文件树宽度约束；旧变更面板合入文件，合并重复面板时丢弃旧网格尺寸。
 * [POS]: 本机界面布局的缓存；会话执行数据由 runtime 保存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export type SessionChatSide = 'left' | 'right' | 'top' | 'bottom'
export type SessionWorkspaceChatSide = SessionChatSide
export type SessionSurface = 'canvas' | 'browser'
export type SessionWorkspaceTab = 'browser' | 'terminal' | 'files' | 'changes'
export type SessionFileScope = 'all' | 'session' | 'git'
export type SessionBrowserBackend = 'personal' | 'embedded'
export type WorkbenchTool = SessionWorkspaceTab | 'canvas'
export type WorkbenchLayout = 'grid' | 'columns' | 'rows'
export const FILE_TREE_WIDTH = { default: 208, min: 180, max: 480 } as const

export interface SessionCanvasView {
  mode: 'fit' | 'custom'
  scale?: number
  centerX?: number
  centerY?: number
}

/** 某个会话上次离开时的界面。对话停靠、画布视口和工作区开关都按会话记，不跟全局偏好混。 */
export interface SessionUiState {
  designChatSide?: SessionChatSide
  designChatWidth?: number
  designChatHeight?: number
  designChatCollapsed?: boolean
  workspaceChatSide?: SessionWorkspaceChatSide
  workspaceChatWidth?: number
  workspaceChatHeight?: number
  /** 用户关掉对话栏后按会话记住；没关过的会话不写这个字段，默认仍显示。 */
  workspaceChatHidden?: boolean
  designSurface?: SessionSurface
  canvasView?: SessionCanvasView
  workspaceOpen?: boolean
  workspaceTab?: SessionWorkspaceTab
  workspaceFileScope?: SessionFileScope
  workspaceFileTreeOpen?: boolean
  workspaceFileTreeWidth?: number
  browserBackend?: SessionBrowserBackend
  browserUrl?: string
  workbenchPanels?: WorkbenchTool[]
  workbenchLayout?: WorkbenchLayout
  workbenchColumnSizes?: number[]
  workbenchRowSizes?: number[]
}

const TABS = new Set<SessionWorkspaceTab>(['browser', 'terminal', 'files', 'changes'])
const key = (sessionId: string) => `monkeyai.session-ui.${sessionId}`

function storage(): Storage | undefined {
  try { return globalThis.localStorage } catch { return undefined }
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function readSessionUiState(sessionId: string): SessionUiState {
  if (!sessionId) return {}
  try {
    const raw = storage()?.getItem(key(sessionId))
    if (!raw) return {}
    const value = JSON.parse(raw) as Partial<SessionUiState>
    const canvas = value.canvasView
    const scale = finite(canvas?.scale)
    const centerX = finite(canvas?.centerX)
    const centerY = finite(canvas?.centerY)
    const width = finite(value.designChatWidth)
    const height = finite(value.designChatHeight)
    const workspaceWidth = finite(value.workspaceChatWidth)
    const workspaceHeight = finite(value.workspaceChatHeight)
    const treeWidth = finite(value.workspaceFileTreeWidth)
    const panels = Array.isArray(value.workbenchPanels) ? [...new Set(value.workbenchPanels.filter(tool => tool === 'canvas' || TABS.has(tool)).map(tool => tool === 'changes' ? 'files' as const : tool))] : undefined
    const resized = panels && panels.length !== value.workbenchPanels?.length
    return {
      ...(value.designChatSide === 'left' || value.designChatSide === 'right' || value.designChatSide === 'top' || value.designChatSide === 'bottom' ? { designChatSide: value.designChatSide } : {}),
      ...(value.workspaceChatSide === 'left' || value.workspaceChatSide === 'right' || value.workspaceChatSide === 'top' || value.workspaceChatSide === 'bottom' ? { workspaceChatSide: value.workspaceChatSide } : {}),
      ...(workspaceWidth !== undefined && workspaceWidth >= 320 && workspaceWidth <= 960 ? { workspaceChatWidth: Math.round(workspaceWidth) } : {}),
      ...(workspaceHeight !== undefined && workspaceHeight >= 220 && workspaceHeight <= 720 ? { workspaceChatHeight: Math.round(workspaceHeight) } : {}),
      ...(typeof value.workspaceChatHidden === 'boolean' ? { workspaceChatHidden: value.workspaceChatHidden } : {}),
      ...(width !== undefined && width >= 320 && width <= 960 ? { designChatWidth: Math.round(width) } : {}),
      ...(height !== undefined && height >= 220 && height <= 720 ? { designChatHeight: Math.round(height) } : {}),
      ...(typeof value.designChatCollapsed === 'boolean' ? { designChatCollapsed: value.designChatCollapsed } : {}),
      ...(value.designSurface === 'canvas' || value.designSurface === 'browser' ? { designSurface: value.designSurface } : {}),
      ...(canvas?.mode === 'fit' || canvas?.mode === 'custom' ? { canvasView: { mode: canvas.mode, ...(scale !== undefined && scale > 0 && scale <= 4 ? { scale } : {}), ...(centerX !== undefined ? { centerX } : {}), ...(centerY !== undefined ? { centerY } : {}) } } : {}),
      ...(typeof value.workspaceOpen === 'boolean' ? { workspaceOpen: value.workspaceOpen } : {}),
      ...(TABS.has(value.workspaceTab as SessionWorkspaceTab) ? { workspaceTab: value.workspaceTab === 'changes' ? 'files' : value.workspaceTab } : {}),
      ...(['all', 'session', 'git'].includes(value.workspaceFileScope ?? '') ? { workspaceFileScope: value.workspaceFileScope } : value.workspaceTab === 'changes' ? { workspaceFileScope: 'git' as const } : {}),
      ...(typeof value.workspaceFileTreeOpen === 'boolean' ? { workspaceFileTreeOpen: value.workspaceFileTreeOpen } : {}),
      ...(treeWidth !== undefined && treeWidth >= FILE_TREE_WIDTH.min && treeWidth <= FILE_TREE_WIDTH.max ? { workspaceFileTreeWidth: Math.round(treeWidth) } : {}),
      ...(value.browserBackend === 'personal' || value.browserBackend === 'embedded' ? { browserBackend: value.browserBackend } : {}),
      ...(panels ? { workbenchPanels: panels } : {}),
      ...(['grid', 'columns', 'rows'].includes(value.workbenchLayout ?? '') ? { workbenchLayout: value.workbenchLayout } : {}),
      ...(!resized && Array.isArray(value.workbenchColumnSizes) && value.workbenchColumnSizes.length <= 5 && value.workbenchColumnSizes.every(size => typeof size === 'number' && Number.isFinite(size) && size >= 10 && size <= 90) ? { workbenchColumnSizes: value.workbenchColumnSizes } : {}),
      ...(!resized && Array.isArray(value.workbenchRowSizes) && value.workbenchRowSizes.length <= 5 && value.workbenchRowSizes.every(size => typeof size === 'number' && Number.isFinite(size) && size >= 10 && size <= 90) ? { workbenchRowSizes: value.workbenchRowSizes } : {}),
      ...(typeof value.browserUrl === 'string' && /^https?:/i.test(value.browserUrl) ? { browserUrl: value.browserUrl } : {}),
    }
  } catch {
    return {}
  }
}

export function writeSessionUiState(sessionId: string, patch: SessionUiState): void {
  if (!sessionId) return
  try {
    const next = { ...readSessionUiState(sessionId), ...patch }
    storage()?.setItem(key(sessionId), JSON.stringify(next))
  } catch { /* Preference storage can be unavailable. */ }
}

export function canvasOffsetForView(view: SessionCanvasView, size: { width: number; height: number }): { x: number; y: number; scale: number } | null {
  if (view.mode !== 'custom' || size.width < 64 || size.height < 64) return null
  const scale = view.scale
  if (scale === undefined || view.centerX === undefined || view.centerY === undefined) return null
  return { scale, x: size.width / 2 - view.centerX * scale, y: size.height / 2 - view.centerY * scale }
}
