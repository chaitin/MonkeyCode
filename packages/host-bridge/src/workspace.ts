/**
 * [INPUT]: 接收账号、会话、标签和视图边界；不依赖具体宿主实现。
 * [OUTPUT]: 导出当前页面的受限外部打开、批注截图复制完成事件、浏览器跨进程页面恢复、普通页签标记、一次性选中及关闭通知、导航消费记录、HTML/Office 预览及视口诊断与顶部直角裁切标记；HTML 缓存截图要求可见预览，后台导出使用独立渲染。可选 createKnowledge 以账号正文创建独立 HTML 页面。可选 createOriginal 使用账号范围和内存原件创建预览。 runScripts 缺省时禁用脚本。
 * [POS]: host-bridge 的工作区协议；locate 只读定位同工作台和账号的原始批注标签，不创建或导航页面；持续批注区分文档就绪与资源加载，以请求回执协调可信浮层与聊天草稿，原生资源由桌面宿主持有；捕获可携带只读目标摘要。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { BrowserAnnotation, BrowserAnnotationRect, BrowserAnnotationTarget, DeviceFileLink, DeviceIdentity, EnvironmentScope } from '@monkeyai/protocol'

export interface WorkspaceScope {
  accountId: string
  sessionId: string
  /** 由主进程按窗口绑定填入；不采信 renderer 自报目标。 */
  device?: DeviceIdentity
}
export interface HtmlPreviewHost {
  /** 为账号已读出的知识库正文创建隔离视图，不读取会话或本机文件。 */
  createKnowledge?(scope: EnvironmentScope, content: string, runScripts?: boolean): Promise<string>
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
  /** 按账号预览已读取的知识库原件，不创建工作区文件。 */
  createOriginal?(scope: EnvironmentScope, format: string, bytes: Uint8Array): Promise<{ id: string; url: string }>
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
  /** 顶边位于工具栏下方时保持直角，仅裁切底部外框圆角。 */
  squareTop?: boolean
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
  /** 可列入页签栏的页面；后台检索页不会设置此标记。 */
  userOpened?: boolean
  /** 本次新页通知请求选中；只在可见页面打开前台标签时发送，不持久保存。 */
  activate?: boolean
  /** 本次通知表示页面已关闭；移除标签，不再保存或重新导航该状态。 */
  closed?: boolean
  url: string
  title: string
  loading: boolean
  /** 主文档已可交互；图片等资源未完成不阻止批注。 */
  documentReady?: boolean
  /** 当前已提交页面的临时标识；只用于绑定用户确认，不持久化。 */
  documentId?: string
  /** 原生标签本次生命周期；同一标签导航时不变，关闭重开不复用。 */
  tabInstanceId?: string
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
export interface ChromeImportProfile { id: string; name: string }
export interface ChromeProfileOffer { profiles: ChromeImportProfile[] }
export interface ChromeImportResult { imported: number; skipped: number; profileUnavailable?: boolean; issue?: 'busy' | 'interruptedAfterWrite' }
export type BrowserTarget = WorkspaceScope & { tabId?: string }
export interface BrowserAnnotationCapture {
  id: string
  dataUrl: string
  baseUri: string
  url: string
  title: string
  capturedAt: number
  width: number
  height: number
  rect: BrowserAnnotationRect
  point?: { x: number; y: number }
  /** 采集时的有界目标证据，不能用于执行网页操作。 */
  target?: BrowserAnnotationTarget
}
export type BrowserAnnotationCommand =
  | { type: 'start'; region?: boolean }
  | { type: 'stop' }
  | { type: 'locate'; id: string; itemId: string }
  | { type: 'edit'; id: string; itemId: string; annotation?: BrowserAnnotation }
  | { type: 'result'; requestId: string; error?: string }
export type BrowserAnnotationEvent = BrowserTarget & (
  | { type: 'state'; active: boolean }
  | { type: 'captured' }
  | { type: 'save'; requestId: string; capture: BrowserAnnotationCapture; annotation: BrowserAnnotation }
  | { type: 'discard' | 'send'; requestId: string; ids: string[] }
)
export interface BrowserHost {
  /** 持续批注由宿主持有实时网页和独立可信输入视图；保存请求只写草稿。 */
  annotate?(scope: BrowserTarget, command: BrowserAnnotationCommand): Promise<BrowserTarget | void>
  syncAnnotations?(scope: WorkspaceScope, annotations: BrowserAnnotation[]): Promise<void>
  onAnnotationEvent?(listener: (event: BrowserAnnotationEvent) => void): () => void
  pickAnnotation?(scope: BrowserTarget): Promise<BrowserAnnotationCapture | null>
  captureAnnotation?(scope: BrowserTarget): Promise<BrowserAnnotationCapture>
  cancelAnnotation?(scope: BrowserTarget): Promise<void>
  markAnnotations?(scope: BrowserTarget, annotation: BrowserAnnotation): Promise<boolean>
  onAnnotationMarker?(listener: (value: BrowserTarget & { id: string; itemId: string }) => void): () => void
  saveAnnotation?(scope: WorkspaceScope, annotation: BrowserAnnotation, image: string): Promise<import('./index').FileAttachment>

  /** 读取已有页面；进程重启后按保存的网址在后台重建，不显示原生视图或重放页面操作。 */
  restore(scope: WorkspaceScope): Promise<BrowserWorkspaceState>
  /** 仅当前地址与 pageTurnUrl 相同的幻灯片页面启用方向键和空格翻页。 */
  show(scope: BrowserTarget, bounds: BrowserBounds, pageTurnUrl?: string): Promise<BrowserState>
  hide(scope: BrowserTarget): Promise<void>
  close(scope: BrowserTarget): Promise<void>
  capture(scope: BrowserTarget): Promise<string>
  navigate(scope: BrowserTarget, url: string, navigationId?: number): Promise<BrowserState>
  action(scope: BrowserTarget, action: BrowserAction): Promise<BrowserState>
  /** 只刷新点击时仍存在的文档，不创建标签。 */
  reloadDocument?(scope: BrowserTarget, url: string, documentId: string): Promise<boolean>
  /** 仅打开该标签当前页面；本地文件须经宿主复核范围和 HTML 类型。 */
  openExternal(scope: BrowserTarget, url: string): Promise<void>
  chromeProfile?(): Promise<ChromeProfileOffer>
  browserFileAction?(scope: BrowserTarget, url: string, documentId: string, kind: 'passwords'|'cookies'|'use-password'): Promise<number|null>
  readProfileHistory?(scope: BrowserTarget, url: string, profileId: string, documentId: string): Promise<{url: string; title: string; visited: number}[]>
  importChromeCookies?(scope: BrowserTarget, url: string, profileId: string, documentId: string): Promise<ChromeImportResult>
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
