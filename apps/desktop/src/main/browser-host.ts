/**
 * [INPUT]: 依赖 Electron 隔离视图、宿主浏览器协议、路径函数与下载通知能力。
 * [OUTPUT]: 提供 BrowserHost、标签标识及下载文件名去重。
 * [POS]: 主进程按窗口、账号与会话托管浏览器视图；只有用户看得见的页面才挂到窗口上，后台页面留在窗口外以免抢走键盘输入；下载落点由宿主提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { app, Notification, shell, WebContentsView, session, type BrowserWindow, type Session, type WebContents } from 'electron'
import { browserUrl, type BrowserBounds, type BrowserState, type BrowserAction, type BrowserTarget, type WorkspaceScope } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'
import { forwardHotkey } from './hotkeys'
import { chromeProfileSummary, readChromeCookies } from './chrome-login'
import { decryptDpapi } from './dpapi'
import { consumePreviewPageTurn } from './preview-page-turn'
import { resolveLocale, type Locale } from './locale'
import { readPrefs } from './prefs'

interface Page {
  scope: WorkspaceScope
  tabId: string
  owner: BrowserWindow
  view: WebContentsView
  state: BrowserState
  visible: boolean
  nativeVisible: boolean
  /** 是否挂在窗口的视图树上：只有用户看得见的页面才挂，后台页面留在窗口外 */
  attached: boolean
  pageTurnUrl?: string
}

/** 缺省标签和显式 main 是同一个页面，避免工作区浏览器和设计浏览器第一页各开一份。 */
export function browserTabId(scope: BrowserTarget): string {
  const tabId = scope.tabId
  if (!tabId || tabId === 'main') return 'main'
  if (!/^[\w-]{1,64}$/.test(tabId)) throw new Error(ErrorCode.invalidWorkspaceScope)
  return tabId
}

/** 下载相关的宿主能力，测试里用替身注入 */
export interface BrowserHostOptions {
  downloadsDir(): string
  fileExists(path: string): boolean
  notify(title: string, body: string, onClick?: () => void): void
  reveal(path: string): void
  locale(): Locale
}

const DOWNLOAD_LABELS: Record<Locale, { done: string; failed: string }> = {
  'zh-CN': { done: '下载完成', failed: '下载失败' },
  'en-US': { done: 'Download complete', failed: 'Download failed' },
}

const defaultOptions: BrowserHostOptions = {
  downloadsDir: () => app.getPath('downloads'),
  fileExists: existsSync,
  notify: (title, body, onClick) => {
    if (!Notification.isSupported()) return
    const notification = new Notification({ title, body })
    if (onClick) notification.on('click', onClick)
    notification.show()
  },
  reveal: path => shell.showItemInFolder(path),
  locale: () => resolveLocale(readPrefs().locale, app.getLocale()),
}

/** 下载目录里已有同名文件时加序号：report.pdf → report (1).pdf；文件名只取 basename，防止网页给出的名字带路径 */
export function uniqueDownloadPath(directory: string, filename: string, exists: (path: string) => boolean = existsSync): string {
  const name = basename(filename.replace(/[\\/]+/g, '_')) || 'download'
  const ext = extname(name)
  const stem = name.slice(0, name.length - ext.length)
  let candidate = join(directory, name)
  for (let index = 1; exists(candidate); index++) candidate = join(directory, `${stem} (${index})${ext}`)
  return candidate
}

export class BrowserHost {
  private pages = new Map<string, Page>()
  private readonly options: BrowserHostOptions
  private downloadSessions = new Set<string>()
  constructor(options: Partial<BrowserHostOptions> = {}) {
    this.options = { ...defaultOptions, ...options }
  }
  private key(owner: BrowserWindow, scope: BrowserTarget) {
    return `${owner.id}:${scope.accountId}:${scope.sessionId}:${browserTabId(scope)}`
  }

  private setPageVisible(page: Page, visible: boolean): void {
    // 页面状态事件会密集触发；重复 setVisible(true) 会让原生视图反复争夺窗口内部焦点。
    if (visible === page.nativeVisible) return
    const ownerFocused = page.owner.isFocused()
    const hostFocused = ownerFocused && page.owner.webContents.isFocused()
    const browserFocused = page.view.webContents.isFocused()
    // 挂载本身会让页面加载抢走窗口内部的键盘输入，所以只在要显示时才挂，收起就摘掉。
    // 顺序不能反：新建的原生视图默认可绘制，先显示再挂载会多出一瞬的可见状态。
    if (visible) { this.setAttached(page, true); page.view.setVisible(true) }
    else { page.view.setVisible(false); this.setAttached(page, false) }
    page.nativeVisible = visible
    // 首次展示可能扰动窗口内部焦点；收起已聚焦页面时也要把输入交回主界面。
    if (ownerFocused && (hostFocused || !visible && browserFocused)) page.owner.webContents.focus()
  }

  /** 未挂载的页面照样能加载和读取内容（检索只用 executeJavaScript，不截图），只是不参与窗口的绘制与输入分配。 */
  private setAttached(page: Page, attached: boolean): void {
    if (attached === page.attached || page.owner.isDestroyed() || page.view.webContents.isDestroyed()) return
    if (attached) page.owner.contentView.addChildView(page.view)
    else page.owner.contentView.removeChildView(page.view)
    page.attached = attached
  }

  /**
   * 已挂载的原生视图加载页面时，Chromium 会把窗口内部的键盘焦点交给它：窗口本身不失焦，
   * 用户只看到输入框光标消失。hostHadFocus 必须在加载前取——加载一旦发生，焦点就已经被交出去了。
   * 只在主界面本来持有输入时交还；用户正在页面里操作时宿主无焦点，不会捣回来。
   */
  private restoreHostFocus(page: Page, hostHadFocus: boolean): void {
    if (!hostHadFocus || page.owner.isDestroyed() || page.view.webContents.isDestroyed()) return
    if (page.view.webContents.isFocused() && !page.owner.webContents.isFocused()) page.owner.webContents.focus()
  }

  /** 内嵌浏览器里的下载不弹保存对话框：直接存到下载目录，完成后系统通知，点击定位文件；每个分区只挂一次 */
  private installDownloads(isolated: Session, partition: string): void {
    if (this.downloadSessions.has(partition)) return
    this.downloadSessions.add(partition)
    isolated.on('will-download', (_event, item) => {
      const target = uniqueDownloadPath(this.options.downloadsDir(), item.getFilename(), this.options.fileExists)
      item.setSavePath(target)
      item.once('done', (_done, state) => {
        const labels = DOWNLOAD_LABELS[this.options.locale()]
        if (state === 'completed') this.options.notify(labels.done, basename(target), () => this.options.reveal(target))
        else if (state === 'interrupted') this.options.notify(labels.failed, basename(target))
        // cancelled 是用户自己取消的，不提示
      })
    })
  }
  has(owner: BrowserWindow, scope: BrowserTarget): boolean {
    const page = this.pages.get(this.key(owner, scope))
    return Boolean(page && !page.view.webContents.isDestroyed())
  }

  private ensure(owner: BrowserWindow, scope: BrowserTarget): Page {
    const tabId = browserTabId(scope)
    scope = { accountId: scope.accountId, sessionId: scope.sessionId, tabId }
    const key = this.key(owner, scope)
    const current = this.pages.get(key)
    if (current && !current.view.webContents.isDestroyed()) return current
    const partition = 'persist:monkeyai-browser-' + scope.accountId
    const isolated = session.fromPartition(partition)
    isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
    isolated.setPermissionCheckHandler(() => false)
    this.installDownloads(isolated, partition)
    const view = new WebContentsView({ webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })
    const page: Page = { scope, tabId, owner, view, visible: false, nativeVisible: false, attached: false, state: { accountId: scope.accountId, sessionId: scope.sessionId, tabId, url: 'about:blank', title: '', loading: false, canGoBack: false, canGoForward: false } }
    this.pages.set(key, page)
    // 新建的原生视图默认可绘制，先设为不可见；并且不挂到窗口上。
    // 挂在窗口上的页面一旦加载网页，就会把窗口内部的键盘焦点交给它：窗口本身不失焦，用户只看到输入框光标消失。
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
      this.setPageVisible(page, page.visible && page.state.url !== 'about:blank' && !page.state.error)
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
        void this.navigate(owner, { accountId: page.scope.accountId, sessionId: page.scope.sessionId, tabId: page.tabId }, browserUrl(url))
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
        return
      }
      // 页面里的全局快捷键：焦点在这个原生视图里时由宿主转交，不然按了没反应
      // 只在界面指定的幻灯片地址翻页；导航到检索网站或交互网页后让页面自己处理按键。
      const turn = page.visible && page.pageTurnUrl === contents.getURL() ? consumePreviewPageTurn(input) : null
      if (turn) {
        owner.webContents.send('workspace:html-preview:turn', turn)
        // 导航会立刻替换预览；拦截 keyDown 会让 Chromium 丢失完整按键周期，后续按键不再送达。
        return
      }
      if (forwardHotkey(owner, input)) event.preventDefault()
    })
    return page
  }

  show(owner: BrowserWindow, scope: BrowserTarget, bounds: BrowserBounds, pageTurnUrl?: string): BrowserState {
    if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width < 0 || bounds.height < 0) throw new Error(ErrorCode.invalidBrowserBounds)
    const page = this.ensure(owner, scope)
    page.pageTurnUrl = pageTurnUrl
    for (const other of this.pages.values())
      if (other.owner === owner && other !== page) {
        other.visible = false
        this.setPageVisible(other, false)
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
    page.view.setBorderRadius(Math.max(0, Math.round((bounds.radius ?? 0) * zoom)))
    page.visible = bounds.width > 0 && bounds.height > 0
    const visible = page.visible && page.state.url !== 'about:blank' && !page.state.error
    this.setPageVisible(page, visible)
    // 不要把焦点交给原生视图。否则浏览器执行时会打断主界面的输入与画布操作。
    return { ...page.state }
  }

  hide(owner: BrowserWindow, scope: BrowserTarget): void {
    const page = this.pages.get(this.key(owner, scope))
    if (!page) return
    page.visible = false
    this.setPageVisible(page, false)
  }

  /** 窗口主页面重新加载后，新页面不知道哪些浏览器视图正显示着：全部藏起来，页面本身保留，重新打开工作区时继续用。 */
  hideAll(ownerId: number): void {
    for (const page of this.pages.values()) {
      if (page.owner.id !== ownerId) continue
      page.visible = false
      this.setPageVisible(page, false)
    }
  }

  close(owner: BrowserWindow, scope: BrowserTarget): void {
    const key = this.key(owner, scope)
    const page = this.pages.get(key)
    if (!page) return
    this.pages.delete(key)
    if (!page.owner.isDestroyed()) page.owner.contentView.removeChildView(page.view)
    if (!page.view.webContents.isDestroyed()) page.view.webContents.close({ waitForBeforeUnload: false })
  }

  async capture(owner: BrowserWindow, scope: BrowserTarget): Promise<string> {
    const page = this.pages.get(this.key(owner, scope))
    if (!page || page.view.webContents.isDestroyed()) throw new Error(ErrorCode.browserUnavailable)
    const image = await page.view.webContents.capturePage()
    if (image.isEmpty()) throw new Error(ErrorCode.browserUnavailable)
    return 'data:image/jpeg;base64,' + image.toJPEG(80).toString('base64')
  }

  contents(owner: BrowserWindow, scope: BrowserTarget): WebContents {
    return this.ensure(owner, scope).view.webContents
  }

  navigate(owner: BrowserWindow, scope: BrowserTarget, input: string): BrowserState {
    const url = browserUrl(input)
    const page = this.ensure(owner, scope)
    page.state.url = url
    page.state.error = undefined
    page.state.loading = true
    this.setPageVisible(page, page.visible && url !== 'about:blank')
    // 加载前记录主界面是否持有输入；检索会连续导航，每次都要按需交还。
    const hostHadFocus = owner.webContents.isFocused()
    void page.view.webContents.loadURL(url).then(() => this.restoreHostFocus(page, hostHadFocus)).catch(() => {}) // did-fail-load 提供页面级错误
    return { ...page.state }
  }

  action(owner: BrowserWindow, scope: BrowserTarget, action: BrowserAction): BrowserState {
    const page = this.ensure(owner, scope),
      contents = page.view.webContents
    if (action === 'back') {
      if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack()
    } else if (action === 'forward') {
      if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward()
    } else if (action === 'reload') contents.reload()
    else if (action === 'stop') contents.stop()
    else if (action === 'download') {
      const url = contents.getURL()
      if (url && url !== 'about:blank') contents.downloadURL(url)
    } else throw new Error(ErrorCode.invalidBrowserAction)
    return { ...page.state }
  }

  chromeProfile() {
    return chromeProfileSummary()
  }

  async importChromeCookies(owner: BrowserWindow, scope: BrowserTarget, pageUrl: string): Promise<{ imported: number; skipped: number }> {
    const page = this.ensure(owner, scope)
    const cookies = await readChromeCookies(pageUrl, { decryptWindowsKey: decryptDpapi })
    const partition = page.view.webContents.session
    let imported = 0
    for (const cookie of cookies) {
      try {
        await partition.cookies.set(cookie)
        imported += 1
      } catch {
        // A stale or unsupported cookie must not prevent valid auth cookies from being imported.
      }
    }
    if (imported > 0) {
      await partition.cookies.flushStore()
      if (!page.view.webContents.isDestroyed()) page.view.webContents.reload()
    }
    return { imported, skipped: cookies.length - imported }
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
