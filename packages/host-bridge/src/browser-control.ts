import type { BrowserHostStatus, BrowserScope, BrowserUploadFile } from '@monkeyai/protocol/browser'

export interface BrowserControlHost {
  status(): Promise<BrowserHostStatus>
  registerNativeHost(): Promise<BrowserHostStatus>
  unregisterNativeHost(): Promise<BrowserHostStatus>
  openExtension(): Promise<void>
  /** Puts the extension folder on the clipboard and returns it. */
  copyExtensionPath(): Promise<string>
  chooseUploadFiles(scope: BrowserScope, tabId: string): Promise<BrowserUploadFile[]>
  pause(scope: BrowserScope, tabId: string): Promise<void>
  takeOver(scope: BrowserScope, tabId: string): Promise<void>
  resume(scope: BrowserScope, tabId: string): Promise<void>
  revoke(scope: BrowserScope, tabId: string): Promise<void>
  focus(scope: BrowserScope, tabId: string): Promise<void>
  resolveUnknown(scope: BrowserScope, tabId: string, operationId: string, grantRevision: number): Promise<void>
  onState(listener: (status: BrowserHostStatus) => void): () => void
}
