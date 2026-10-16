export type SessionChatSide = 'left' | 'right'
export type SessionSurface = 'canvas' | 'browser'
export type SessionWorkspaceTab = 'browser' | 'terminal' | 'files' | 'changes'
export type SessionBrowserBackend = 'personal' | 'embedded'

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
  designChatCollapsed?: boolean
  workspaceChatSide?: SessionChatSide
  designSurface?: SessionSurface
  canvasView?: SessionCanvasView
  workspaceOpen?: boolean
  workspaceTab?: SessionWorkspaceTab
  browserBackend?: SessionBrowserBackend
  browserUrl?: string
  /** 本会话选用的媒体模型；只用于回显，生成时以 Runtime 里记的值为准 */
  mediaImageModelId?: string
  mediaVideoModelId?: string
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
    return {
      ...(value.designChatSide === 'left' || value.designChatSide === 'right' ? { designChatSide: value.designChatSide } : {}),
      ...(value.workspaceChatSide === 'left' || value.workspaceChatSide === 'right' ? { workspaceChatSide: value.workspaceChatSide } : {}),
      ...(width !== undefined && width >= 320 && width <= 960 ? { designChatWidth: Math.round(width) } : {}),
      ...(typeof value.designChatCollapsed === 'boolean' ? { designChatCollapsed: value.designChatCollapsed } : {}),
      ...(value.designSurface === 'canvas' || value.designSurface === 'browser' ? { designSurface: value.designSurface } : {}),
      ...(canvas?.mode === 'fit' || canvas?.mode === 'custom' ? { canvasView: { mode: canvas.mode, ...(scale !== undefined && scale > 0 && scale <= 4 ? { scale } : {}), ...(centerX !== undefined ? { centerX } : {}), ...(centerY !== undefined ? { centerY } : {}) } } : {}),
      ...(typeof value.workspaceOpen === 'boolean' ? { workspaceOpen: value.workspaceOpen } : {}),
      ...(TABS.has(value.workspaceTab as SessionWorkspaceTab) ? { workspaceTab: value.workspaceTab } : {}),
      ...(value.browserBackend === 'personal' || value.browserBackend === 'embedded' ? { browserBackend: value.browserBackend } : {}),
      ...(typeof value.browserUrl === 'string' && /^https?:/i.test(value.browserUrl) ? { browserUrl: value.browserUrl } : {}),
      ...(typeof value.mediaImageModelId === 'string' && value.mediaImageModelId ? { mediaImageModelId: value.mediaImageModelId } : {}),
      ...(typeof value.mediaVideoModelId === 'string' && value.mediaVideoModelId ? { mediaVideoModelId: value.mediaVideoModelId } : {}),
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
