/**
 * [INPUT]: 接收账号、会话、标签和视图边界；不依赖具体宿主实现。
 * [OUTPUT]: 导出浏览器恢复、预览与终端接口及视口诊断；HTML 缓存截图要求可见预览，后台导出使用独立渲染。
 * [POS]: host-bridge 的工作区协议；前端与 preload 共用，原生资源由桌面宿主持有。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DeviceFileLink, DeviceIdentity } from '@monkeyai/protocol'

export interface WorkspaceScope {
  accountId: string
  sessionId: string
  /** 由主进程按窗口绑定填入；不采信 renderer 自报目标。 */
  device?: DeviceIdentity
}
export interface HtmlPreviewHost {
  /** 为已经读出的 HTML 分配独立来源；文件读取仍经 ACP。 */
  create(scope: WorkspaceScope, path: string, content: string): Promise<string>
  /** 仅幻灯片预览开启 pageTurns；普通 HTML 的按键交给页面。 */
  show(url: string, bounds: BrowserBounds, pageTurns?: boolean): Promise<void>
  hide(url: string): Promise<void>
  /** 采集可见预览的当前画面；视图隐藏、窗口隐藏或最小化时拒绝，调用方保留旧缓存。 */
  capture(url: string): Promise<string>
  /** 在隐藏的固定尺寸 Renderer 中渲染并截图，不依赖已有预览视图。 */
  render(scope: WorkspaceScope, path: string, content: string, width: number, height: number): Promise<string>
  revoke(url: string): Promise<void>
  /** 已开启翻页的预览获得焦点时，左右方向键和空格由宿主转回页面。 */
  onPageTurn?(listener: (delta: 1 | -1) => void): () => void
}
export interface OfficePreviewHost {
  /** 为工作区里的 office 文件（docx/pptx/xlsx）建立本地预览会话，返回预览页地址。 */
  create(scope: WorkspaceScope, path: string, remoteLink?: DeviceFileLink): Promise<{ id: string; url: string }>
  show(url: string, bounds: BrowserBounds): Promise<void>
  hide(url: string): Promise<void>
  capture(url: string): Promise<string>
  revoke(url: string): Promise<void>
}
export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
  /** 视图贴着圆角面板时，用同一半径裁切原生层。原生视图不吃 CSS overflow。 */
  radius?: number
}
export type NativeViewportSurface = 'browser' | 'html' | 'office'
export type NativeViewportVisibility = 'visible' | 'obscured' | 'hidden' | 'released'
export type NativeViewportObstructionReason = 'sidebar-overlap' | 'hit-test' | 'pointer-events-none' | 'inert'
/** 只包含界面结构与几何；不传网页地址、正文、输入值或截图数据。 */
export interface NativeViewportDiagnostic {
  viewportId: string
  surface: NativeViewportSurface
  /** 前端的显示决策；released 表示该轮视图生命周期已清理。 */
  state: NativeViewportVisibility
  viewport: BrowserBounds
  snapshotReady: boolean
  obstruction: {
    reason: NativeViewportObstructionReason
    element: { instance: number; tag: string; role: string | null; slot: string | null; path: string }
    bounds: BrowserBounds
    overlap: BrowserBounds
    style: { opacity: string; visibility: string; display: string; pointerEvents: string; zIndex: string }
    inert: boolean
    open: boolean
    closed: boolean
  } | null
}
export interface BrowserState extends WorkspaceScope {
  /** 设计浏览器标签。缺省或 main 是会话里的默认页。 */
  tabId?: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  error?: string
  /** 已消费的显式导航，面板重建后不可再导航回旧入口。 */
  navigation?: { id: number; url: string }
}
export interface BrowserWorkspaceState {
  tabs: BrowserState[]
  activeTabId: string
}
export type BrowserAction = 'back' | 'forward' | 'reload' | 'stop' | 'download'
export interface ChromeProfileOffer {
  available: boolean
  name?: string
}
export type BrowserTarget = WorkspaceScope & { tabId?: string }
export interface BrowserHost {
  /** 只读取当前窗口内已有页面；不创建、不导航、不显示原生视图。 */
  restore(scope: WorkspaceScope): Promise<BrowserWorkspaceState>
  /** 仅当前地址与 pageTurnUrl 相同的幻灯片页面启用方向键和空格翻页。 */
  show(scope: BrowserTarget, bounds: BrowserBounds, pageTurnUrl?: string): Promise<BrowserState>
  hide(scope: BrowserTarget): Promise<void>
  close(scope: BrowserTarget): Promise<void>
  capture(scope: BrowserTarget): Promise<string>
  navigate(scope: BrowserTarget, url: string, navigationId?: number): Promise<BrowserState>
  action(scope: BrowserTarget, action: BrowserAction): Promise<BrowserState>
  chromeProfile?(): Promise<ChromeProfileOffer>
  importChromeCookies?(scope: BrowserTarget, url: string): Promise<{ imported: number; skipped: number }>
  /** 把焦点交回窗口，避免内嵌页面吃掉工具栏的第一次点击。 */
  focusHost?(): void
  onState(listener: (state: BrowserState) => void): () => void
  onFocusAddress(listener: (scope: WorkspaceScope) => void): () => void
  onResearch?(listener: (target: WorkspaceScope & { url: string; phase?: 'show' | 'done' }) => void): () => void
  /** Renderer reports the surface selected by the user so agent visibility queries reflect manual toggles. */
  reportBuiltinVisibility?(scope: WorkspaceScope, visible: boolean): Promise<void>
  /** Agent-requested design canvas browser visibility change. */
  onBuiltinVisibility?(listener: (target: WorkspaceScope & { visible: boolean }) => void): () => void
}
export interface TerminalState extends WorkspaceScope {
  id: string
  cwd: string
  title: string
  output: string
  sequence: number
  running: boolean
  exitCode?: number
}
export interface TerminalEvent extends WorkspaceScope {
  id: string
  sequence: number
  data?: string
  exitCode?: number
}
export interface TerminalHost {
  open(scope: WorkspaceScope, cols: number, rows: number, attachmentId: string): Promise<TerminalState>
  write(scope: WorkspaceScope, terminalId: string, data: string): Promise<void>
  resize(scope: WorkspaceScope, terminalId: string, cols: number, rows: number): Promise<void>
  close(scope: WorkspaceScope, terminalId: string): Promise<void>
  detach(scope: WorkspaceScope, terminalId: string, attachmentId: string): Promise<void>
  acknowledge(scope: WorkspaceScope, terminalId: string, sequence: number): Promise<void>
  onData(listener: (event: TerminalEvent) => void): () => void
}
