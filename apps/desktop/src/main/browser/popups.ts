/**
 * [INPUT]: 依赖 Electron 原生子窗口、工作台归属和浏览器 URL 契约。
 * [OUTPUT]: 提供 BrowserPopups，保留 window.open 的 opener 并列举、关闭和回收会话弹窗。
 * [POS]: 内置浏览器的弹窗生命周期；弹窗沿用页面分区，不替换发起页或扩大账号作用域。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import type { BrowserWindow, WebContents } from 'electron'
import { browserUrl, type WorkspaceScope } from '@monkeyai/host-bridge'
import type { WorkspaceOwner } from '../workbench-owner'

type Popup = { scope: WorkspaceScope; ownerId: number; tabId: string; window: BrowserWindow }
export class BrowserPopups {
  private entries = new Map<number, Popup>()

  install(contents: WebContents, ownerId: number, scope: WorkspaceScope, visible: () => boolean): void {
    contents.setWindowOpenHandler(({ url }) => {
      try { browserUrl(url) } catch { return { action: 'deny' } }
      return { action: 'allow', overrideBrowserWindowOptions: { show: visible(), webPreferences: { session: contents.session, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } } }
    })
    contents.on('did-create-window', window => {
      const popup: Popup = { scope: { ...scope }, ownerId, tabId: 'popup-' + randomUUID(), window }
      const id = window.webContents.id
      this.entries.set(id, popup)
      window.once('closed', () => { this.entries.delete(id) })
      const navigate = (event: { preventDefault(): void }, url: string) => {
        try { browserUrl(url) } catch { event.preventDefault() }
      }
      window.webContents.on('will-navigate', navigate)
      window.webContents.on('will-redirect', navigate)
      this.install(window.webContents, ownerId, scope, () => window.isVisible())
    })
  }

  list(scope: WorkspaceScope): { owner: WorkspaceOwner; contents: WebContents; tabId: string; active: boolean }[] {
    return [...this.entries.values()].filter(popup => popup.scope.accountId === scope.accountId && popup.scope.sessionId === scope.sessionId && !popup.window.isDestroyed() && !popup.window.webContents.isDestroyed() && /^https?:\/\//.test(popup.window.webContents.getURL()))
      .map(popup => ({ owner: popup.window, contents: popup.window.webContents, tabId: popup.tabId, active: popup.window.isVisible() }))
  }

  owns(accountId: string, contents: WebContents): boolean {
    const popup = this.entries.get(contents.id)
    return popup?.scope.accountId === accountId && !popup.window.isDestroyed()
  }

  close(scope: WorkspaceScope, contentsId: number): boolean {
    const popup = this.entries.get(contentsId)
    if (!popup || popup.scope.accountId !== scope.accountId || popup.scope.sessionId !== scope.sessionId) return false
    this.entries.delete(contentsId)
    if (!popup.window.isDestroyed()) popup.window.destroy()
    return true
  }

  release(accountId?: string, sessionId?: string, ownerId?: number): void {
    for (const [id, popup] of [...this.entries]) {
      if (accountId && popup.scope.accountId !== accountId || sessionId && popup.scope.sessionId !== sessionId || ownerId && popup.ownerId !== ownerId) continue
      this.close(popup.scope, id)
    }
  }

  retainAccount(accountId: string | null): void {
    for (const popup of [...this.entries.values()]) if (popup.scope.accountId !== accountId) this.release(popup.scope.accountId)
  }
}
