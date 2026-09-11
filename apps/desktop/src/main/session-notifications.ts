import { app, ipcMain, Notification, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { NativeSessionNotification, SessionNotificationTarget } from '@monkeyai/host-bridge'
import { currentAccount } from './accounts'

export function setupSessionNotifications(getWindow: () => BrowserWindow | null): void {
  const notices = new Map<string, { notification: Notification; target: SessionNotificationTarget }>()
  const validTarget = (value: unknown): value is SessionNotificationTarget => {
    if (!value || typeof value !== 'object') return false
    const target = value as SessionNotificationTarget
    return ['id', 'sessionId', 'accountId'].every(key => typeof target[key as keyof SessionNotificationTarget] === 'string' && /^[\w-]{1,160}$/.test(target[key as keyof SessionNotificationTarget]))
      && typeof target.serverUrl === 'string' && target.serverUrl.length <= 2048
  }
  const currentScope = (target: SessionNotificationTarget) => {
    const account = currentAccount()
    return account?.id === target.accountId && account.server.url === target.serverUrl
  }
  const trusted = (event: IpcMainInvokeEvent) => {
    const window = getWindow()
    return window && !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame
  }
  const dismiss = (id: string) => {
    const entry = notices.get(id)
    notices.delete(id)
    entry?.notification.close()
  }
  ipcMain.handle('session-notification:show', (event, value: unknown) => {
    if (!trusted(event) || !validTarget(value)) return false
    const data = value as NativeSessionNotification
    if (!currentScope(data) || !['success', 'request', 'error'].includes(data.kind) || typeof data.title !== 'string' || typeof data.body !== 'string') return false
    // Replace this conversation's earlier reminder, and discard old account notices.
    for (const [id, entry] of notices) if (!currentScope(entry.target) || entry.target.sessionId === data.sessionId) dismiss(id)
    const window = getWindow()!
    if (window.isVisible() && window.isFocused() && !window.isMinimized()) return false
    if (!Notification.isSupported()) return false
    const target: SessionNotificationTarget = { id: data.id, sessionId: data.sessionId, accountId: data.accountId, serverUrl: data.serverUrl }
    try {
      const notification = new Notification({ title: data.title.slice(0, 160), body: data.body.slice(0, 300), silent: true })
      notices.set(data.id, { notification, target })
      notification.on('click', () => {
        if (notices.get(target.id)?.notification !== notification || !currentScope(target)) { dismiss(target.id); return }
        const window = getWindow()
        if (!window || window.isDestroyed()) return
        if (window.isMinimized()) window.restore()
        window.show()
        window.focus()
        window.webContents.send('session-notification:click', target)
        dismiss(target.id)
      })
      const forget = () => { if (notices.get(target.id)?.notification === notification) notices.delete(target.id) }
      notification.on('close', forget)
      notification.on('failed', forget)
      notification.show()
      return true
    } catch { dismiss(target.id); return false }
  })
  ipcMain.handle('session-notification:dismiss', (event, target: unknown) => {
    if (!trusted(event) || !validTarget(target)) return
    const entry = notices.get(target.id)
    if (entry && entry.target.accountId === target.accountId && entry.target.serverUrl === target.serverUrl && entry.target.sessionId === target.sessionId) dismiss(target.id)
  })
  app.on('before-quit', () => { for (const id of notices.keys()) dismiss(id) })
}
