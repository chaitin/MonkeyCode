/**
 * [INPUT]: 依赖 Electron 类型、宿主能力契约与 Web 请求类型。
 * [OUTPUT]: 定义宿主身份、能力、传输、更新安全、NativeView 与平台安装接口。
 * [POS]: 桌面版本差异边界；业务只能读取已安装实现，平台不依赖主进程业务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Rectangle, WebContents } from 'electron'
import type { HostFeatures } from '@monkeyai/host-bridge'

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

export interface UpdateSecurity {
  verify(publishers: string[], file: string): Promise<null>
  install(publishers: string[], file: string, args: string[], sha512: string, beforeLaunch: () => Promise<void>): Promise<void>
}

export interface DesktopPlatform {
  readonly terminalOptions?: { useConpty?: boolean; useConptyDll?: boolean }
  readonly updateSecurity?: UpdateSecurity
  readonly features: HostFeatures
  readonly appName: string
  readonly appScheme: string
  readonly developmentAppScheme: string
  readonly webDist: string
  readonly updateUrlEnvironment: string
  readonly userDataEnvironment: string
  readonly WebSocket: typeof WebSocket
  readonly designProviderEntry?: string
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
