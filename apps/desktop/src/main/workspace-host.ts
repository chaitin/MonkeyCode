import { readFileSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { isAccountId, type BrowserBounds, type BrowserAction, type WorkspaceScope } from '@monkeyai/host-bridge'
import { addAccountChangeListener, currentAccount, profileDir, setBeforeAccountRemoval } from './accounts'
import { readAuthFile } from './credentials'
import { BrowserHost } from './browser-host'
import { TerminalHost } from './terminal-host'
import { HtmlPreviewHost } from './html-preview-host'
import { setSessionDeletedListener } from './runtime'

function activeScope(value: unknown): WorkspaceScope {
  const account = currentAccount()
  if (!account || !readAuthFile(join(profileDir(account.id), 'auth.json'))?.loggedIn) throw new Error('no_active_account')
  const scope = value as WorkspaceScope | null
  if (!scope || scope.accountId !== account.id || !isAccountId(scope.sessionId)) throw new Error('invalid_workspace_scope')
  return { accountId: account.id, sessionId: scope.sessionId }
}
export function sessionWorkspace(value: unknown): WorkspaceScope & { cwd: string } {
  const scope = activeScope(value)
  const { accountId, sessionId } = scope
  const meta = JSON.parse(readFileSync(join(profileDir(accountId), 'runtime', 'sessions', sessionId, 'meta.json'), 'utf8'))
  if (meta.id !== sessionId || typeof meta.cwd !== 'string' || !isAbsolute(meta.cwd) || !statSync(meta.cwd).isDirectory()) throw new Error('invalid_workspace')
  return { ...scope, cwd: meta.cwd }
}

function ownerOf(event: IpcMainInvokeEvent): BrowserWindow {
  const owner = BrowserWindow.fromWebContents(event.sender)
  if (!owner || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) throw new Error('invalid_workspace_sender')
  return owner
}

export function setupWorkspaceHost() {
  const browser = new BrowserHost(),
    terminal = new TerminalHost(),
    previews = new HtmlPreviewHost()
  const cleanup = () => {
    browser.release()
    terminal.release()
    previews.release()
  }
  setSessionDeletedListener((accountId, sessionId) => {
    browser.release(accountId, sessionId)
    terminal.release(accountId, sessionId)
    previews.release(accountId, sessionId)
  })
  app.on('before-quit', cleanup)
  addAccountChangeListener(() => {
    const id = currentAccount()?.id ?? null
    browser.retainAccount(id)
    terminal.retainAccount(id)
    previews.retainAccount(id)
  })
  setBeforeAccountRemoval(async (id) => {
    terminal.release(id)
    await previews.removeAccount(id)
    await browser.removeAccount(id)
  })
  ipcMain.handle('workspace:html-preview:create', (event, value: unknown, path: string, content: string) => {
    const owner = ownerOf(event), scope = sessionWorkspace(value)
    return previews.create(owner, scope, path, content)
  })
  ipcMain.handle('workspace:html-preview:show', (event, url: string, bounds: BrowserBounds) => previews.show(ownerOf(event), url, bounds))
  ipcMain.handle('workspace:html-preview:hide', (event, url: string) => previews.hide(ownerOf(event), url))
  ipcMain.handle('workspace:html-preview:capture', (event, url: string) => previews.capture(ownerOf(event), url))
  ipcMain.handle('workspace:html-preview:revoke', (event, url: string) => {
    previews.revoke(ownerOf(event), url)
  })
  const browserScope = (event: IpcMainInvokeEvent, value: unknown) => {
    const owner = ownerOf(event),
      scope = activeScope(value)
    if (!browser.has(owner, scope)) sessionWorkspace(scope)
    return { owner, scope }
  }
  ipcMain.handle('workspace:browser:show', (event, value: unknown, bounds: BrowserBounds) => {
    const { owner, scope } = browserScope(event, value)
    return browser.show(owner, scope, bounds)
  })
  ipcMain.handle('workspace:browser:hide', (event, id: unknown) => {
    const owner = ownerOf(event)
    browser.hide(owner, activeScope(id))
  })
  ipcMain.handle('workspace:browser:capture', (event, value: unknown) => {
    const { owner, scope } = browserScope(event, value)
    return browser.capture(owner, scope)
  })
  ipcMain.handle('workspace:browser:navigate', (event, value: unknown, url: string) => {
    const { owner, scope } = browserScope(event, value)
    return browser.navigate(owner, scope, url)
  })
  ipcMain.handle('workspace:browser:action', (event, value: unknown, action: BrowserAction) => {
    const { owner, scope } = browserScope(event, value)
    return browser.action(owner, scope, action)
  })
  ipcMain.handle('workspace:terminal:open', (event, id: unknown, cols: number, rows: number, attachmentId: string) => {
    const owner = ownerOf(event),
      scope = sessionWorkspace(id)
    return terminal.open(
      scope,
      owner.id,
      scope.cwd,
      cols,
      rows,
      (value) => {
        if (!owner.isDestroyed()) owner.webContents.send('workspace:terminal:data', value)
      },
      attachmentId,
    )
  })
  ipcMain.handle('workspace:terminal:write', (event, scope: unknown, id: string, data: string) => {
    const owner = ownerOf(event)
    terminal.write(activeScope(scope), owner.id, id, data)
  })
  ipcMain.handle('workspace:terminal:resize', (event, scope: unknown, id: string, cols: number, rows: number) => {
    const owner = ownerOf(event)
    terminal.resize(activeScope(scope), owner.id, id, cols, rows)
  })
  // 清理操作不再读取已被删除的 meta，但仍绑定当前账号和发起请求的窗口。
  const cleanupScope = (event: IpcMainInvokeEvent, id: unknown) => {
    const owner = ownerOf(event)
    return { owner, scope: activeScope(id) }
  }
  ipcMain.handle('workspace:terminal:close', (event, sessionId: unknown, id: string) => {
    const { owner, scope } = cleanupScope(event, sessionId)
    terminal.close(scope, owner.id, id)
  })
  ipcMain.handle('workspace:terminal:detach', (event, sessionId: unknown, id: string, attachmentId: string) => {
    const { owner, scope } = cleanupScope(event, sessionId)
    terminal.detach(scope, owner.id, id, attachmentId)
  })
  ipcMain.handle('workspace:terminal:acknowledge', (event, sessionId: unknown, id: string, seq: number) => {
    const { owner, scope } = cleanupScope(event, sessionId)
    terminal.acknowledge(scope, owner.id, id, seq)
  })
  return {
    attach(owner: BrowserWindow) {
      const id = owner.id
      owner.on('closed', () => {
        browser.release(undefined, undefined, id)
        terminal.release(undefined, undefined, id)
        previews.release(undefined, undefined, id)
      })
    },
  }
}
