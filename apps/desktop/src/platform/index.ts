/**
 * [INPUT]: 依赖 Electron 稳定的 WebContents 类型与 Web 请求类型。
 * [OUTPUT]: 定义 DesktopPlatform、NativeView 与平台安装、读取接口。
 * [POS]: 桌面版本差异边界；业务只能读取已安装实现，平台不依赖主进程业务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Rectangle, WebContents } from 'electron'

export interface NativeView {
  readonly webContents: WebContents
  setBounds(bounds: Rectangle): void
  setBorderRadius(radius: number): void
  setVisible(visible: boolean): void
  dispose(): void
  canGoBack(): boolean
  canGoForward(): boolean
  goBack(): void
  goForward(): void
}

export type ProtocolHandler = (request: Request) => Response | Promise<Response>

export interface DesktopPlatform {
  createView(ownerId: number, partition: string, options?: { detachWhenHidden?: boolean }): NativeView
  registerAppProtocol(scheme: string, handler: ProtocolHandler): void
  registerPreviewProtocol(partition: string, scheme: string, handler: ProtocolHandler): void
  /** 默认保护主界面的子 frame，保留主 frame 与 about:blank/srcdoc；显式 allow 则校验每个 frame。 */
  protectFrames(contentsId: number, allow?: (url: string) => boolean): void
  fetch(input: string, init?: RequestInit): Promise<Response>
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
