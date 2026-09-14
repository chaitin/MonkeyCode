import { WebContentsView, session, type BrowserWindow } from 'electron'
import { browserUrl, type BrowserBounds, type BrowserState, type BrowserAction, type WorkspaceScope } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'

interface Page {
  scope: WorkspaceScope
  owner: BrowserWindow
  view: WebContentsView
  state: BrowserState
  visible: boolean
}

export class BrowserHost {
  private pages = new Map<string, Page>()
  private key(owner: BrowserWindow, scope: WorkspaceScope) {
    return `${owner.id}:${scope.accountId}:${scope.sessionId}`
  }
  has(owner: BrowserWindow, scope: WorkspaceScope): boolean {
    const page = this.pages.get(this.key(owner, scope))
    return Boolean(page && !page.view.webContents.isDestroyed())
  }

  private ensure(owner: BrowserWindow, scope: WorkspaceScope): Page {
    scope = { accountId: scope.accountId, sessionId: scope.sessionId }
    const key = this.key(owner, scope)
    const current = this.pages.get(key)
    if (current && !current.view.webContents.isDestroyed()) return current
    const partition = 'persist:monkeyai-browser-' + scope.accountId
    const isolated = session.fromPartition(partition)
    isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
    isolated.setPermissionCheckHandler(() => false)
    const view = new WebContentsView({ webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })
    const page: Page = { scope, owner, view, visible: false, state: { ...scope, url: 'about:blank', title: '', loading: false, canGoBack: false, canGoForward: false } }
    this.pages.set(key, page)
    owner.contentView.addChildView(view)
    view.setVisible(false)
    const contents = view.webContents
    const send = () => {
      if (contents.isDestroyed() || owner.isDestroyed() || this.pages.get(key) !== page) return
      Object.assign(page.state, {
        url: contents.getURL() || page.state.url,
        title: contents.getTitle(),
        loading: contents.isLoading(),
        canGoBack: contents.navigationHistory.canGoBack(),
        canGoForward: contents.navigationHistory.canGoForward(),
      })
      view.setVisible(page.visible && page.state.url !== 'about:blank' && !page.state.error)
      owner.webContents.send('workspace:browser:state', { ...page.state })
    }
    contents.on('did-start-loading', () => {
      page.state.error = undefined
      send()
    })
    contents.on('did-stop-loading', send)
    contents.on('did-navigate', send)
    contents.on('did-navigate-in-page', send)
    contents.on('page-title-updated', send)
    contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) {
        page.state.error = description
        send()
      }
    })
    contents.on('render-process-gone', () => {
      page.state.error = 'browser_process_exited'
      send()
    })
    contents.on('will-navigate', (event, url) => {
      try {
        browserUrl(url)
      } catch {
        event.preventDefault()
      }
    })
    contents.on('will-redirect', (event, url) => {
      try {
        browserUrl(url)
      } catch {
        event.preventDefault()
      }
    })
    contents.setWindowOpenHandler(({ url }) => {
      if (this.pages.get(key) !== page || owner.isDestroyed()) return { action: 'deny' }
      try {
        void this.navigate(owner, scope, browserUrl(url))
      } catch {
        /* 不向系统交接未知协议 */
      }
      return { action: 'deny' }
    })
    contents.on('before-input-event', (event, input) => {
      const modifier = process.platform === 'darwin' ? input.meta : input.control
      if (input.type === 'keyDown' && modifier && !input.alt && input.key.toLowerCase() === 'l') {
        event.preventDefault()
        owner.webContents.focus()
        owner.webContents.send('workspace:browser:focus-address', scope)
      }
    })
    return page
  }

  show(owner: BrowserWindow, scope: WorkspaceScope, bounds: BrowserBounds): BrowserState {
    if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width < 0 || bounds.height < 0) throw new Error(ErrorCode.invalidBrowserBounds)
    const page = this.ensure(owner, scope)
    for (const other of this.pages.values())
      if (other.owner === owner && other !== page) {
        other.visible = false
        other.view.setVisible(false)
      }
    const zoom = owner.webContents.getZoomFactor()
    const [width, height] = owner.getContentSize()
    const x = Math.max(0, Math.min(width, Math.round(bounds.x * zoom))),
      y = Math.max(0, Math.min(height, Math.round(bounds.y * zoom)))
    page.view.setBounds({
      x,
      y,
      width: Math.max(0, Math.min(width - x, Math.round(bounds.width * zoom))),
      height: Math.max(0, Math.min(height - y, Math.round(bounds.height * zoom))),
    })
    page.visible = bounds.width > 0 && bounds.height > 0
    page.view.setVisible(page.visible && page.state.url !== 'about:blank' && !page.state.error)
    return { ...page.state }
  }

  hide(owner: BrowserWindow, scope: WorkspaceScope): void {
    const page = this.pages.get(this.key(owner, scope))
    if (!page) return
    page.visible = false
    page.view.setVisible(false)
  }

  async capture(owner: BrowserWindow, scope: WorkspaceScope): Promise<string> {
    const page = this.pages.get(this.key(owner, scope))
    if (!page || page.view.webContents.isDestroyed()) throw new Error(ErrorCode.browserUnavailable)
    const image = await page.view.webContents.capturePage()
    if (image.isEmpty()) throw new Error(ErrorCode.browserUnavailable)
    return 'data:image/jpeg;base64,' + image.toJPEG(80).toString('base64')
  }

  navigate(owner: BrowserWindow, scope: WorkspaceScope, input: string): BrowserState {
    const url = browserUrl(input)
    const page = this.ensure(owner, scope)
    page.state.url = url
    page.state.error = undefined
    page.state.loading = true
    page.view.setVisible(page.visible && url !== 'about:blank')
    void page.view.webContents.loadURL(url).catch(() => {}) // did-fail-load 提供页面级错误
    return { ...page.state }
  }

  action(owner: BrowserWindow, scope: WorkspaceScope, action: BrowserAction): BrowserState {
    const page = this.ensure(owner, scope),
      contents = page.view.webContents
    if (action === 'back') {
      if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack()
    } else if (action === 'forward') {
      if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward()
    } else if (action === 'reload') contents.reload()
    else if (action === 'stop') contents.stop()
    else throw new Error(ErrorCode.invalidBrowserAction)
    return { ...page.state }
  }

  release(accountId?: string, sessionId?: string, ownerId?: number): void {
    for (const [key, page] of this.pages) {
      if ((accountId && page.scope.accountId !== accountId) || (sessionId && page.scope.sessionId !== sessionId) || (ownerId && page.owner.id !== ownerId)) continue
      this.pages.delete(key)
      if (!page.owner.isDestroyed()) page.owner.contentView.removeChildView(page.view)
      if (!page.view.webContents.isDestroyed()) page.view.webContents.close({ waitForBeforeUnload: false })
    }
  }

  retainAccount(accountId: string | null): void {
    for (const page of [...this.pages.values()]) if (page.scope.accountId !== accountId) this.release(page.scope.accountId)
  }

  async removeAccount(accountId: string): Promise<void> {
    this.release(accountId)
    const isolated = session.fromPartition('persist:monkeyai-browser-' + accountId)
    await Promise.all([isolated.clearStorageData(), isolated.clearCache(), isolated.closeAllConnections()])
  }
}
