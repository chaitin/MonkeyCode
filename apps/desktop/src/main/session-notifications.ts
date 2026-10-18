/**
 * [INPUT]: 依赖受信任发送工作台、当前账号和 Electron 系统通知。
 * [OUTPUT]: 按发起工作台替换、关闭和唤起会话通知，拒绝旧页面的迟到点击。
 * [POS]: 多设备工作台的原生通知边界；显示容器变化不改变通知目标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { WorkspaceOwner } from './workbench-owner'
import { app, Notification } from 'electron'
import type { NativeSessionNotification, SessionNotificationTarget } from '@monkeyai/host-bridge'
import { currentAccount } from './accounts'
import { handle, trustedWorkspace } from './ipc'

export function setupSessionNotifications(): void {
  const notices = new Map<string, { notification: Notification; target: SessionNotificationTarget; owner: WorkspaceOwner }>()
  const observed = new WeakSet<WorkspaceOwner>()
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
  const dismiss = (id: string) => {
    const entry = notices.get(id)
    notices.delete(id)
    entry?.notification.close()
  }
  const observe = (owner: WorkspaceOwner) => {
    if (observed.has(owner)) return
    observed.add(owner)
    const close = () => { for (const [key, entry] of notices) if (entry.owner === owner) dismiss(key) }
    owner.once('closed', close)
    owner.webContents.on('render-process-gone', close)
    owner.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) close() })
  }
  // 发送方校验由 ipc.handle 统一做；目标格式不对只是不弹，不算错误
  const raw = (args: unknown[]): [unknown] => [args[0]]
  handle('session-notification:show', raw, (event, value) => {
    if (!validTarget(value)) return false
    const data = value as NativeSessionNotification
    if (!currentScope(data) || !['success', 'request', 'error'].includes(data.kind) || typeof data.title !== 'string' || typeof data.body !== 'string') return false
    const window = trustedWorkspace(event)
    if (window.isDestroyed()) return false
    // 相同会话标识可以出现在不同执行设备，只有同一窗口的提醒互相替换。
    for (const [id, entry] of notices) if (!currentScope(entry.target) || entry.owner === window && entry.target.sessionId === data.sessionId) dismiss(id)
    if (window.isVisible() && window.isFocused() && !window.isMinimized()) return false
    if (!Notification.isSupported()) return false
    observe(window)
    const key = `${window.id}:${data.id}`, frame = window.webContents.mainFrame
    const target: SessionNotificationTarget = { id: data.id, sessionId: data.sessionId, accountId: data.accountId, serverUrl: data.serverUrl }
    try {
      const notification = new Notification({ title: data.title.slice(0, 160), body: data.body.slice(0, 300), silent: true })
      notices.set(key, { notification, target, owner: window })
      notification.on('click', () => {
        if (notices.get(key)?.notification !== notification) return
        if (!currentScope(target) || window.isDestroyed() || window.webContents.mainFrame !== frame) { dismiss(key); return }
        if (window.isMinimized()) window.restore()
        window.show()
        window.focus()
        window.webContents.send('session-notification:click', target)
        dismiss(key)
      })
      const forget = () => { if (notices.get(key)?.notification === notification) notices.delete(key) }
      notification.on('close', forget)
      notification.on('failed', forget)
      notification.show()
      return true
    } catch { dismiss(key); return false }
  })
  handle('session-notification:dismiss', raw, (event, target) => {
    if (!validTarget(target)) return
    const window = trustedWorkspace(event), key = `${window.id}:${target.id}`
    const entry = notices.get(key)
    if (entry && entry.owner === window && entry.target.accountId === target.accountId && entry.target.serverUrl === target.serverUrl && entry.target.sessionId === target.sessionId) dismiss(key)
  })
  app.on('before-quit', () => { for (const id of notices.keys()) dismiss(id) })
}
