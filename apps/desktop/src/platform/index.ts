/**
 * [INPUT]: 依赖 Electron 类型、宿主能力契约与 Web 请求类型。
 * [OUTPUT]: 定义宿主身份、Windows 首屏恢复能力、原生新页接入能力、视图创建参数、标题栏背景策略、传输、截图作用域、图片剪贴板与工作台接口；圆角可指定保留顶部直角。
 * [POS]: 桌面版本差异边界；业务只能读取已安装实现，平台不依赖主进程业务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Rectangle, Session, WebContents, WebContentsViewConstructorOptions, WebPreferences } from 'electron'
import type { HostFeatures } from '@monkeyai/host-bridge'

/** 接收 Chromium 已创建的页面，保留 opener、请求正文与来源策略。 */
export interface NativeViewOptions {
  detachWhenHidden?: boolean
  windowOptions?: WebContentsViewConstructorOptions
}

export interface NativeView {
  readonly webContents: WebContents
  /** 维持平台所需的捕获状态；调用方负责可见性与期限，完成或失败后释放状态。 */
  withFrameCapture<T>(capture: () => Promise<T>): Promise<T>
  setBounds(bounds: Rectangle): void
  setBorderRadius(radius: number, squareTop?: boolean): void
  setBackgroundColor(color: string): void
  setVisible(visible: boolean): void
  dispose(): void
  canGoBack(): boolean
  canGoForward(): boolean
  goBack(): void
  goForward(): void
}

/** 业务页面及其原生预览共同移动；窗口身份与工作台身份分别保存。 */
export interface NativeWorkbench {
  readonly webContents: WebContents
  setBounds(bounds: Rectangle): void
  setVisible(visible: boolean): void
  move(windowId: number): void
  createView(partition: string, options?: NativeViewOptions): NativeView
  dispose(): void
}

export type ProtocolHandler = (request: Request) => Response | Promise<Response>
export type TitleBarOverlayBackground = 'transparent' | 'opaque'

export interface DesktopPlatform {
  /** 标准 Windows 宿主在首屏断点崩溃后可重启并关闭硬件加速。 */
  readonly windowsRendererStartupRecovery?: boolean
  /** 支持 setWindowOpenHandler.createWindow；旧内核保留原生弹窗及 opener。 */
  readonly supportsWindowOpenView?: boolean
  /** 默认透出页面背景；旧原生按钮图层无法透底时使用主题实色。 */
  readonly titleBarOverlayBackground?: TitleBarOverlayBackground
  readonly features: HostFeatures
  readonly appName: string
  readonly appScheme: string
  readonly developmentAppScheme: string
  readonly webDist: string
  readonly updateUrlEnvironment: string
  /** 组件更新根下的平台目录，例如 win/x64、win7/x64、mac/arm64。 */
  readonly updateTargetPath: string
  readonly userDataEnvironment: string
  readonly WebSocket: typeof WebSocket
  readonly designProviderEntry?: string
  readonly imageWorkerEntry?: string
  writeClipboardImage(png: Buffer): Promise<void>
  createWorkbench(ownerId: number, windowId: number, preferences: WebPreferences): NativeWorkbench
  createView(ownerId: number, partition: string, options?: NativeViewOptions): NativeView
  registerAppProtocol(scheme: string, handler: ProtocolHandler): void
  registerPreviewProtocol(partition: string, scheme: string, handler: ProtocolHandler): void
  /** 默认保护主界面的子 frame，保留主 frame 与 about:blank/srcdoc；显式 allow 则校验每个 frame。 */
  protectFrames(contentsId: number, allow?: (url: string) => boolean): void
  fetch(input: string | Request, init?: RequestInit, session?: Session): Promise<Response>
}

let platform: DesktopPlatform | undefined

export function installDesktopPlatform(value: DesktopPlatform): void {
  if (platform) throw new Error('Desktop platform already installed')
  platform = value
}

export function desktopPlatform(): DesktopPlatform {
  if (!platform) throw new Error('Desktop platform has not been installed')
  return platform
}
