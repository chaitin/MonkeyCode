/**
 * [INPUT]: 依赖 protocol/browser 的连接状态、页面作用域和文件摘要。
 * [OUTPUT]: 提供 BrowserControlHost，声明桌面浏览器控制与当前账号网站权限重置入口。
 * [POS]: 界面与 preload 共用的浏览器宿主契约；账号和页面身份由主进程复核。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { BrowserHostStatus, BrowserScope, BrowserUploadFile } from '@monkeyai/protocol/browser'

export interface BrowserControlHost {
  status(): Promise<BrowserHostStatus>
  registerNativeHost(): Promise<BrowserHostStatus>
  unregisterNativeHost(): Promise<BrowserHostStatus>
  openExtension(): Promise<void>
  /** Puts the extension folder on the clipboard and returns it. */
  copyExtensionPath(): Promise<string>
  /** Harmony only: copy the extension into a user-chosen folder. Empty path means the picker was canceled. */
  exportExtension(browser?: 'haitai' | 'huawei'): Promise<{ path: string; remembered: boolean }>
  resetSitePermissions(accountId: string): Promise<void>
  chooseUploadFiles(scope: BrowserScope, tabId: string): Promise<BrowserUploadFile[]>
  pause(scope: BrowserScope, tabId: string): Promise<void>
  takeOver(scope: BrowserScope, tabId: string): Promise<void>
  resume(scope: BrowserScope, tabId: string): Promise<void>
  revoke(scope: BrowserScope, tabId: string): Promise<void>
  focus(scope: BrowserScope, tabId: string): Promise<void>
  resolveUnknown(scope: BrowserScope, tabId: string, operationId: string, grantRevision: number): Promise<void>
  onState(listener: (status: BrowserHostStatus) => void): () => void
}
