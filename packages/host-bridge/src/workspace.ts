export interface WorkspaceScope {
  accountId: string
  sessionId: string
}
export interface HtmlPreviewHost {
  /** 为已经读出的 HTML 分配独立来源；文件读取仍经 ACP。 */
  create(scope: WorkspaceScope, path: string, content: string): Promise<string>
  show(url: string, bounds: BrowserBounds): Promise<void>
  hide(url: string): Promise<void>
  capture(url: string): Promise<string>
  /** 在隔离且不可见的原生视图中按指定尺寸渲染并截图。 */
  render(scope: WorkspaceScope, path: string, content: string, width: number, height: number): Promise<string>
  revoke(url: string): Promise<void>
  /** 发布到本机回环地址，供内置浏览器打开并交互。 */
  publish(scope: WorkspaceScope, path: string, content: string): Promise<string>
  /** 预览视图获得焦点时，左右方向键由宿主转回页面翻页。 */
  onPageTurn?(listener: (delta: 1 | -1) => void): () => void
}
export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
}
export interface BrowserState extends WorkspaceScope {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  error?: string
}
export type BrowserAction = 'back' | 'forward' | 'reload' | 'stop' | 'download'
export interface ChromeProfileOffer {
  available: boolean
  name?: string
}
export interface BrowserHost {
  show(scope: WorkspaceScope, bounds: BrowserBounds): Promise<BrowserState>
  hide(scope: WorkspaceScope): Promise<void>
  capture(scope: WorkspaceScope): Promise<string>
  navigate(scope: WorkspaceScope, url: string): Promise<BrowserState>
  action(scope: WorkspaceScope, action: BrowserAction): Promise<BrowserState>
  chromeProfile?(): Promise<ChromeProfileOffer>
  importChromeCookies?(scope: WorkspaceScope, url: string): Promise<{ imported: number }>
  onState(listener: (state: BrowserState) => void): () => void
  onFocusAddress(listener: (scope: WorkspaceScope) => void): () => void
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
