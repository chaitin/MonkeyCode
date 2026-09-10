import { WebContentsView, session, type BrowserWindow } from 'electron'
import type { BrowserBounds, WorkspaceScope } from '@monkeyai/host-bridge'
import { HTML_PREVIEW_SCHEME, HtmlPreviewPages } from './html-preview'

interface Preview extends WorkspaceScope {
  owner: BrowserWindow
  view: WebContentsView
}

/** HTML 使用无应用 preload 的原生视图，存储分区与应用及内置浏览器都分开。 */
export class HtmlPreviewHost {
  private documents = new HtmlPreviewPages()
  private views = new Map<string, Preview>()
  private partitions = new Set<string>()

  private isolated(accountId: string) {
    const partition = 'persist:monkeyai-preview-' + accountId
    const isolated = session.fromPartition(partition)
    if (!this.partitions.has(partition)) {
      isolated.protocol.handle(HTML_PREVIEW_SCHEME, request => this.documents.response(request, accountId))
      isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
      isolated.setPermissionCheckHandler(() => false)
      this.partitions.add(partition)
    }
    return isolated
  }

  async create(owner: BrowserWindow, scope: WorkspaceScope, path: string, content: string): Promise<string> {
    const url = this.documents.create(owner.id, scope, path, content)
    const view = new WebContentsView({ webPreferences: { session: this.isolated(scope.accountId), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })
    this.views.set(url, { ...scope, owner, view })
    owner.contentView.addChildView(view)
    view.setVisible(false)
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    view.webContents.on('will-navigate', event => event.preventDefault())
    view.webContents.on('will-frame-navigate', event => event.preventDefault())
    view.webContents.on('will-redirect', event => event.preventDefault())
    try {
      await view.webContents.loadURL(url)
      return url
    } catch (error) {
      this.revoke(owner, url)
      throw error
    }
  }

  show(owner: BrowserWindow, url: string, bounds: BrowserBounds): void {
    const preview = this.views.get(url)
    if (!preview || preview.owner !== owner || preview.view.webContents.isDestroyed()) throw new Error('html_preview_unavailable')
    if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width < 0 || bounds.height < 0) throw new Error('invalid_preview_bounds')
    for (const other of this.views.values()) if (other.owner === owner && other !== preview) other.view.setVisible(false)
    const zoom = owner.webContents.getZoomFactor()
    const [width, height] = owner.getContentSize()
    const x = Math.max(0, Math.min(width, Math.round(bounds.x * zoom))), y = Math.max(0, Math.min(height, Math.round(bounds.y * zoom)))
    preview.view.setBounds({ x, y, width: Math.max(0, Math.min(width - x, Math.round(bounds.width * zoom))), height: Math.max(0, Math.min(height - y, Math.round(bounds.height * zoom))) })
    preview.view.setVisible(bounds.width > 0 && bounds.height > 0)
  }

  hide(owner: BrowserWindow, url: string): void {
    const preview = this.views.get(url)
    if (preview?.owner === owner) preview.view.setVisible(false)
  }

  async capture(owner: BrowserWindow, url: string): Promise<string> {
    const preview = this.views.get(url)
    if (!preview || preview.owner !== owner || preview.view.webContents.isDestroyed()) throw new Error('html_preview_unavailable')
    const image = await preview.view.webContents.capturePage()
    if (image.isEmpty()) throw new Error('html_preview_unavailable')
    return 'data:image/jpeg;base64,' + image.toJPEG(80).toString('base64')
  }

  revoke(owner: BrowserWindow, url: string): void {
    const preview = this.views.get(url)
    if (!preview || preview.owner !== owner) return
    this.views.delete(url)
    this.documents.revoke(owner.id, url)
    if (!owner.isDestroyed()) owner.contentView.removeChildView(preview.view)
    if (!preview.view.webContents.isDestroyed()) preview.view.webContents.close({ waitForBeforeUnload: false })
  }

  release(accountId?: string, sessionId?: string, ownerId?: number): void {
    for (const [url, preview] of this.views) {
      if ((accountId !== undefined && preview.accountId !== accountId) || (sessionId !== undefined && preview.sessionId !== sessionId) || (ownerId !== undefined && preview.owner.id !== ownerId)) continue
      this.revoke(preview.owner, url)
    }
  }

  retainAccount(accountId: string | null): void {
    for (const [url, preview] of this.views) if (preview.accountId !== accountId) this.revoke(preview.owner, url)
  }

  async removeAccount(accountId: string): Promise<void> {
    this.release(accountId)
    const isolated = this.isolated(accountId)
    await Promise.all([isolated.clearStorageData(), isolated.clearCache(), isolated.closeAllConnections()])
  }
}
