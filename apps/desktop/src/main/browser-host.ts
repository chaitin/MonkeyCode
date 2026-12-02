/**
 * [INPUT]: 依赖工作台宿主、平台隔离视图、设备界面语言、网站权限、弹窗和下载通知能力。
 * [OUTPUT]: 提供批注原标签只读定位及 BrowserHost、网页链接的新标签、页面销毁通知、全局显示缩放、跨进程页签恢复、会话隔离枚举、导航消费记录、焦点保护、文档就绪后的批注与键盘接管及下载文件名去重与授权下载跟踪；登录导入绑定已确认的主文档，读取前按账号与站点互斥，返回已写入后的中断状态；当前页外部打开复核会话、真实路径与 HTML 类型。 原生视口保留工具栏下方直角与底部圆角。
 * [POS]: 主进程按工作台、账号与会话托管浏览器视图及独立可信批注浮层；仅可见页面挂入所属容器，后台页面保留非零视口且不抢键盘输入；原生弹窗保留 opener，网站权限按账号和来源保存选择，本地文档与子资源按真实路径限制在会话工作目录及临时目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { getDomain } from 'tldts'
import { basename, extname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { WorkspaceOwner } from './workbench-owner'
import { app, Notification, shell, session, type HandlerDetails, type LoadURLOptions, type Session, type WebContents, type WebContentsViewConstructorOptions, type WindowOpenHandlerResponse } from 'electron'
import { desktopPlatform, type NativeView } from '../platform'
import { browserUrl, type BrowserBounds, type BrowserState, type BrowserWorkspaceState, type BrowserAction, type BrowserTarget, type WorkspaceScope } from '@monkeyai/host-bridge'
import { ErrorCode, type BrowserAnnotation } from '@monkeyai/protocol'
import type { BrowserAnnotationCapture, BrowserAnnotationCommand } from '@monkeyai/host-bridge'
import type { BrowserAnnotationSession } from './browser/annotation-session'
import { forwardHotkey } from './hotkeys'
import { chromeProfileSummary, readChromeCookies, readProfileHistory } from './chrome-login'
import { decryptDpapi } from './dpapi'
import { consumePreviewPageTurn } from './preview-page-turn'
import { resolveLocale, type Locale } from './locale'
import { readPrefs } from './prefs'
import { followUiScale } from './ui-scale'
import { markBrowserAnnotations } from './browser/annotation-markers'
import { cancelBrowserAnnotation, captureBrowserAnnotation, pickBrowserAnnotation } from './browser/annotations'
import { BrowserPopups } from './browser/popups'
import { browserLocalFile, installBrowserLocalFiles } from './browser/local-files.ts'
import { openBrowserPage } from './browser/external-open.ts'
import { EmbeddedDownloads } from './browser/embedded-downloads'
import { installBrowserPermissions, forgetBrowserPermissions } from './browser/permissions'

interface Page {
  scope: WorkspaceScope
  tabId: string
  owner: WorkspaceOwner
  ownerId: number
  view: NativeView
  state: BrowserState
  visible: boolean
  nativeVisible: boolean
  userOpened: boolean
  lastShown: number
  preserveHostFocus: boolean
  pageTurnUrl?: string
  loaded?: Promise<void>
  annotationBounds?: Electron.Rectangle
  annotations?: BrowserAnnotationSession
  annotationReady?: Promise<BrowserAnnotationSession>
}

export interface SavedBrowserWorkspace {
  tabs: { id: string; url: string; title: string; userOpened: boolean; navigation?: BrowserState['navigation'] }[]
  activeTabId: string
}

/** 缺省标签和显式 main 是同一个页面，避免工作区浏览器和设计浏览器第一页各开一份。 */
export function browserTabId(scope: BrowserTarget): string {
  const tabId = scope.tabId
  if (!tabId || tabId === 'main') return 'main'
  if (!/^[\w-]{1,64}$/.test(tabId)) throw new Error(ErrorCode.invalidWorkspaceScope)
  return tabId
}

/** 会话工作目录、页签持久化与下载的宿主能力，测试里用替身注入 */
export interface BrowserHostOptions {
  workspace(scope: WorkspaceScope): Promise<string>
  openExternal(url: string, assertCurrent: () => Promise<void>): Promise<void>
  downloadsDir(): string
  fileExists(path: string): boolean
  notify(title: string, body: string, onClick?: () => void): void
  reveal(path: string): void
  locale(): Locale
  readWorkspace(scope: WorkspaceScope): SavedBrowserWorkspace | undefined
  saveWorkspace(scope: WorkspaceScope, state: SavedBrowserWorkspace): void
  removeWorkspace(scope: WorkspaceScope): void
  storeAnnotationCapture(scope: WorkspaceScope, capture: BrowserAnnotationCapture): Promise<BrowserAnnotationCapture>
}

const DOWNLOAD_LABELS: Record<Locale, { done: string; failed: string }> = {
  'zh-TW': {
    done: "下載完成",
    failed: "下載失敗",
  },
  'ja-JP': {
    done: "ダウンロードが完了しました",
    failed: "ダウンロードできませんでした",
  },
  'ko-KR': {
    done: "다운로드 완료",
    failed: "다운로드 실패",
  },
  'es-419': {
    done: "Descarga completada",
    failed: "No se pudo descargar el archivo",
  },
  'fr-FR': {
    done: "Téléchargement terminé",
    failed: "Échec du téléchargement",
  },
  'de-DE': {
    done: "Download abgeschlossen",
    failed: "Download fehlgeschlagen",
  },
  'ru-RU': {
    done: "Скачивание завершено",
    failed: "Не удалось скачать файл",
  },
  'ar': {
    done: "اكتمل التنزيل",
    failed: "تعذّر تنزيل الملف",
  },
  'zh-CN': { done: '下载完成', failed: '下载失败' },
  'en-US': { done: 'Download complete', failed: 'Download failed' },
}

const defaultOptions: BrowserHostOptions = {
  workspace: async () => '',
  openExternal: (url, assertCurrent) => openBrowserPage(url, assertCurrent, app, shell),
  readWorkspace: () => undefined,
  saveWorkspace: () => {},
  removeWorkspace: () => {},
  storeAnnotationCapture: async (_scope, capture) => capture,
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
  private shownSequence = 0
  private hydrated = new Set<string>()
  private restoring = new Set<string>()
  private saved = new Map<string, string>()
  private popups = new BrowserPopups()
  private permissionSessions = new WeakSet<Session>()
  private readonly options: BrowserHostOptions
  private downloadSessions = new Set<string>()
  private downloadPaths = new Set<string>()
  private automationDownloads = new EmbeddedDownloads()
  private readonly chromeImportLocks = new Set<string>()
  constructor(options: Partial<BrowserHostOptions> = {}) {
    this.options = { ...defaultOptions, ...options }
  }
  private key(owner: WorkspaceOwner, scope: BrowserTarget) {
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
    page.view.setVisible(visible)
    page.nativeVisible = visible
    page.annotations?.visibility(visible)
    // 首次展示可能扰动窗口内部焦点；收起已聚焦页面时也要把输入交回主界面。
    if (ownerFocused && page.owner.isFocused() && !page.owner.webContents.isFocused() && (hostFocused || !visible && browserFocused)) page.owner.webContents.focus()
  }

  /**
   * 已挂载的原生视图加载页面时，Chromium 会把窗口内部的键盘焦点交给它：窗口本身不失焦，
   * 用户只看到输入框光标消失。必须在导航开始前记录主界面是否持有输入，收到原生 focus 后在下一事件轮交还，避免重入原生焦点分配。
   * 用户手动输入/点击页面会取消归还，避免旧加载回调覆盖用户选择；窗口失焦后绝不执行 focus。
   */
  private restoreHostFocus(page: Page): void {
    if (!page.preserveHostFocus || !page.nativeVisible || page.owner.isDestroyed() || !page.owner.isFocused() || page.view.webContents.isDestroyed()) return
    if (page.view.webContents.isFocused() && !page.owner.webContents.isFocused()) page.owner.webContents.focus()
  }

  /** 内嵌浏览器里的下载不弹保存对话框：直接存到下载目录，完成后系统通知，点击定位文件；每个分区只挂一次 */
  private installDownloads(isolated: Session, partition: string): void {
    if (this.downloadSessions.has(partition)) return
    this.downloadSessions.add(partition)
    isolated.on('will-download', (_event, item, contents) => {
      const save = (filename: string) => {
        const target = uniqueDownloadPath(this.options.downloadsDir(), filename, path => this.options.fileExists(path) || this.downloadPaths.has(path))
        item.setSavePath(target)
        this.downloadPaths.add(target)
        item.once('done', (_done, state) => {
          this.downloadPaths.delete(target)
          const labels = DOWNLOAD_LABELS[this.options.locale()]
          if (state === 'completed') this.options.notify(labels.done, basename(target), () => this.options.reveal(target))
          else if (state === 'interrupted') this.options.notify(labels.failed, basename(target))
          // cancelled 是用户自己取消的，不提示
        })
      }
      if (!this.automationDownloads.accept(item, contents, save)) save(item.getFilename())
    })
  }
  has(owner: WorkspaceOwner, scope: BrowserTarget): boolean {
    const page = this.pages.get(this.key(owner, scope))
    return Boolean(page && !page.view.webContents.isDestroyed())
  }

  private workspaceKey(owner: WorkspaceOwner, scope: WorkspaceScope): string { return `${owner.id}:${scope.accountId}:${scope.sessionId}` }

  private hydrate(owner: WorkspaceOwner, scope: WorkspaceScope): void {
    const key = this.workspaceKey(owner, scope)
    if (this.hydrated.has(key)) return
    this.hydrated.add(key)
    const saved = this.options.readWorkspace(scope)
    if (!saved) return
    this.restoring.add(key)
    try {
      for (const tab of saved.tabs) {
        const target = { ...scope, tabId: tab.id }
        if (this.has(owner, target)) continue
        const page = this.ensure(owner, target)
        page.userOpened = tab.userOpened
        page.lastShown = tab.id === saved.activeTabId ? ++this.shownSequence : 0
        page.state.title = tab.title
        page.state.navigation = tab.navigation && { ...tab.navigation }
        this.navigate(owner, target, tab.url)
      }
    } finally { this.restoring.delete(key) }
  }

  async ready(owner: WorkspaceOwner, scope: WorkspaceScope): Promise<void> {
    this.hydrate(owner, scope)
    const loaded = Promise.all([...this.pages.values()].filter(page => page.owner === owner && page.scope.accountId === scope.accountId && page.scope.sessionId === scope.sessionId).flatMap(page => page.loaded ? [page.loaded] : []))
    // 一个网站长时间不结束加载，不能拖住整个会话的发现和新开页；它仍在后台继续加载。
    let timer: ReturnType<typeof setTimeout> | undefined
    try { await Promise.race([loaded, new Promise<void>(resolve => { timer = setTimeout(resolve, 5000) })]) }
    finally { if (timer) clearTimeout(timer) }
  }

  private persist(owner: WorkspaceOwner, scope: WorkspaceScope): void {
    const key = this.workspaceKey(owner, scope)
    if (this.restoring.has(key)) return
    const pages = [...this.pages.values()].filter(page => page.owner === owner && page.scope.accountId === scope.accountId && page.scope.sessionId === scope.sessionId && !page.view.webContents.isDestroyed())
    const selected = pages.filter(page => page.userOpened).reduce<Page | undefined>((last, page) => !last || page.lastShown > last.lastShown ? page : last, undefined)
    const state: SavedBrowserWorkspace = { tabs: pages.map(page => ({ id: page.tabId, url: page.state.url, title: page.state.title, userOpened: page.userOpened, ...(page.state.navigation ? { navigation: page.state.navigation } : {}) })), activeTabId: selected?.tabId ?? 'main' }
    const value = JSON.stringify(state)
    if (this.saved.get(key) === value) return
    try { this.options.saveWorkspace(scope, state); this.saved.set(key, value) }
    catch (error) { console.warn('[browser] Could not save pages:', error) }
  }

  restore(owner: WorkspaceOwner, scope: WorkspaceScope): BrowserWorkspaceState {
    this.hydrate(owner, scope)
    const pages = [...this.pages.values()].filter(page => page.owner === owner && page.scope.accountId === scope.accountId && page.scope.sessionId === scope.sessionId && page.userOpened && !page.view.webContents.isDestroyed())
    const selected = pages.reduce<Page | undefined>((last, page) => !last || page.lastShown > last.lastShown ? page : last, undefined)
    return { tabs: pages.map(page => ({ ...page.state, ...(page.state.navigation ? { navigation: { ...page.state.navigation } } : {}) })), activeTabId: selected?.tabId ?? 'main' }
  }

  /** 发现同会话全部网页及本地预览，包括后台检索页；不创建页面或改变可见性。 */
  automationPages(scope: WorkspaceScope): { owner: WorkspaceOwner; contents: WebContents; tabId: string; active: boolean; downloads: EmbeddedDownloads }[] {
    const pages = [...this.pages.values()].filter(page => page.scope.accountId === scope.accountId && page.scope.sessionId === scope.sessionId && !page.owner.isDestroyed() && !page.view.webContents.isDestroyed() && /^(?:https?|file):\/\//.test(page.view.webContents.getURL()))
      .map(page => ({ owner: page.owner, contents: page.view.webContents, tabId: page.tabId, active: page.visible }))
    return [...pages, ...this.popups.list(scope)].map(page => ({ ...page, downloads: this.automationDownloads }))
  }

  closeAutomation(scope: WorkspaceScope, contentsId: number): boolean {
    const page = [...this.pages.values()].find(page => page.scope.accountId === scope.accountId && page.scope.sessionId === scope.sessionId && page.view.webContents.id === contentsId)
    if (page) { this.close(page.owner, { ...scope, tabId: page.tabId }); return true }
    return this.popups.close(scope, contentsId)
  }

  private openLink(source: Page, details: HandlerDetails): WindowOpenHandlerResponse {
    const { owner } = source
    const scope = { ...source.scope, tabId: 'tab-' + randomUUID() }
    const open = (windowOptions?: WebContentsViewConstructorOptions) => {
      const page = this.ensure(owner, scope, windowOptions)
      page.userOpened = true
      page.state.url = details.url
      page.state.loading = true
      const activate = source.visible && details.disposition === 'foreground-tab'
      if (activate) page.lastShown = ++this.shownSequence
      // 已有子页面由 Chromium 继续导航；中键等没有子页面的请求才由宿主加载。
      if (!windowOptions?.webContents) this.navigate(owner, scope, details.url, undefined, { httpReferrer: details.referrer })
      this.persist(owner, scope)
      owner.webContents.send('workspace:browser:state', { ...page.state, userOpened: true, activate })
      return page.view.webContents
    }
    return { action: 'allow', outlivesOpener: true, createWindow: open }
  }

  private ensure(owner: WorkspaceOwner, scope: BrowserTarget, windowOptions?: WebContentsViewConstructorOptions): Page {
    const tabId = browserTabId(scope)
    scope = { accountId: scope.accountId, sessionId: scope.sessionId, tabId }
    const key = this.key(owner, scope)
    const current = this.pages.get(key)
    if (current && !current.view.webContents.isDestroyed()) return current
    const partition = 'persist:monkeyai-browser-' + scope.accountId
    const isolated = session.fromPartition(partition)
    if (!this.permissionSessions.has(isolated)) {
      this.permissionSessions.add(isolated)
      installBrowserLocalFiles(isolated, contentsId => {
        const page = [...this.pages.values()].find(page => page.view.webContents.id === contentsId && !page.owner.isDestroyed() && !page.view.webContents.isDestroyed())
        return page?.scope ?? this.popups.scope(contentsId)
      }, scope => this.options.workspace(scope))
      installBrowserPermissions(isolated, scope.accountId, contents => this.popups.owns(scope.accountId, contents) || [...this.pages.values()].some(page => page.scope.accountId === scope.accountId && page.view.webContents === contents && !page.owner.isDestroyed()))
    }
    this.installDownloads(isolated, partition)
    const view = desktopPlatform().createView(owner.id, partition, { detachWhenHidden: true, windowOptions })
    // 后台页不挂载，但必须有可布局的视口；零尺寸会让正常的填写和点击都被判为不可交互。
    const [width, height] = owner.getContentSize()
    view.setBounds({ x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, height) })
    const page: Page = { scope, tabId, owner, ownerId: owner.id, view, visible: false, nativeVisible: false, userOpened: false, lastShown: 0, preserveHostFocus: false, state: { accountId: scope.accountId, sessionId: scope.sessionId, tabId, tabInstanceId: randomUUID(), url: 'about:blank', title: '', loading: false, documentReady: false, canGoBack: false, canGoForward: false } }
    this.pages.set(key, page)
    const contents = view.webContents
    contents.on('destroyed', () => {
      // 主动关闭或工作台释放已先移除条目；旧页面的迟到销毁不能删除同名新页。
      if (this.pages.get(key) === page) this.close(owner, scope)
    })
    followUiScale(contents)
    // 页面脚本的延迟导航在工具返回之后仍会抢原生焦点，不能只在命令完成时补救。
    contents.on('did-start-navigation', (details, _url, inPlace, mainFrame) => {
      if (details.isMainFrame ?? mainFrame) {
        page.state.documentId = undefined
        page.preserveHostFocus = owner.isFocused() && owner.webContents.isFocused()
        if (!(details.isSameDocument ?? inPlace)) page.state.documentReady = false
      }
    })
    contents.on('focus', () => { setImmediate(() => this.restoreHostFocus(page)) })
    contents.on('before-mouse-event', (_event, input) => {
      if (input.type === 'mouseDown') page.preserveHostFocus = false
    })
    const send = () => {
      if (contents.isDestroyed() || owner.isDestroyed() || this.pages.get(key) !== page) return
      Object.assign(page.state, {
        url: contents.getURL() || page.state.url,
        title: contents.getTitle(),
        loading: contents.isLoading(),
        canGoBack: view.canGoBack(),
        canGoForward: view.canGoForward(),
      })
      this.setPageVisible(page, page.visible && page.state.url !== 'about:blank' && !page.state.error)
      this.persist(owner, scope)
      owner.webContents.send('workspace:browser:state', { ...page.state, userOpened: page.userOpened })
    }
    contents.on('did-start-loading', () => {
      page.state.error = undefined
      send()
    })
    contents.on('dom-ready', () => { page.state.documentReady = true; send() })
    contents.on('did-stop-loading', () => {
      page.state.documentReady = !page.state.error
      // 取消导航后可能仍显示原文档：允许重新确认，但不能复用原先的确认。
      if (!page.state.documentId && page.state.documentReady && /^https?:/.test(contents.getURL())) page.state.documentId = randomUUID()
      send()
    })
    contents.on('did-navigate', () => { page.state.documentId = randomUUID(); send() })
    contents.on('did-navigate-in-page', (_event, _url, mainFrame) => {
      if (mainFrame) page.state.documentId = randomUUID()
      send()
    })
    contents.on('page-title-updated', send)
    contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) {
        page.state.error = description
        send()
      }
    })
    contents.on('render-process-gone', () => {
      page.state.documentId = undefined
      page.annotations?.dispose()
      page.state.documentReady = false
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
    // 旧内核无法接入 Chromium 子页面；保留原生弹窗，不能用重新加载 URL 切断 opener。
    this.popups.install(contents, owner.id, scope, () => page.visible, desktopPlatform().supportsWindowOpenView ? details => this.openLink(page, details) : undefined)
    contents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown') page.preserveHostFocus = false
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

  show(owner: WorkspaceOwner, scope: BrowserTarget, bounds: BrowserBounds, pageTurnUrl?: string): BrowserState {
    if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width < 0 || bounds.height < 0) throw new Error(ErrorCode.invalidBrowserBounds)
    this.hydrate(owner, scope)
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
    page.annotationBounds = {
      x,
      y,
      width: Math.max(0, Math.min(width - x, Math.round(bounds.width * zoom))),
      height: Math.max(0, Math.min(height - y, Math.round(bounds.height * zoom))),
    }
    page.view.setBounds(page.annotationBounds)
    page.annotations?.layout(page.annotationBounds)
    page.view.setBorderRadius(Math.max(0, Math.round((bounds.radius ?? 0) * zoom)), bounds.squareTop === true)
    page.visible = bounds.width > 0 && bounds.height > 0
    if (page.visible) { page.userOpened = true; page.lastShown = ++this.shownSequence }
    const visible = page.visible && page.state.url !== 'about:blank' && !page.state.error
    this.setPageVisible(page, visible)
    // 不要把焦点交给原生视图。否则浏览器执行时会打断主界面的输入与画布操作。
    this.persist(owner, scope)
    return { ...page.state }
  }

  hide(owner: WorkspaceOwner, scope: BrowserTarget): void {
    const page = this.pages.get(this.key(owner, scope))
    if (!page) return
    page.visible = false
    cancelBrowserAnnotation(page.view.webContents)
    this.setPageVisible(page, false)
  }

  /** 窗口主页面重新加载后，新页面不知道哪些浏览器视图正显示着：全部藏起来，页面本身保留，重新打开工作区时继续用。 */
  hideAll(ownerId: number): void {
    for (const page of this.pages.values()) {
      if (page.ownerId !== ownerId) continue
      page.visible = false
      this.setPageVisible(page, false)
    }
  }

  close(owner: WorkspaceOwner, scope: BrowserTarget): void {
    const key = this.key(owner, scope)
    const page = this.pages.get(key)
    if (!page) return
    this.pages.delete(key)
    page.annotations?.dispose()
    page.view.dispose()
    this.persist(owner, scope)
    if (!owner.isDestroyed()) owner.webContents.send('workspace:browser:state', { ...page.state, closed: true })
  }

  async annotate(owner: WorkspaceOwner, scope: BrowserTarget, command: BrowserAnnotationCommand): Promise<BrowserTarget | void> {
    if (command.type === 'locate') {
      const page = [...this.pages.values()].find(page => page.owner === owner && page.scope.accountId === scope.accountId && !page.view.webContents.isDestroyed() && page.annotations?.hasAnnotation(command.id, command.itemId))
      if (!page) throw new Error('原网页已关闭或内容已变化，无法定位这条批注')
      return { accountId: page.scope.accountId, sessionId: page.scope.sessionId, tabId: page.tabId }
    }
    const page = this.pages.get(this.key(owner, scope))
    if (!page || page.view.webContents.isDestroyed()) {
      if (command.type === 'edit') throw new Error('原网页已关闭，无法修改这条批注')
      return
    }
    if (command.type === 'stop' || command.type === 'result') { await page.annotations?.command(command); return }
    if (!page.nativeVisible) throw new Error(ErrorCode.annotationPageObscured)
    if (!page.state.documentReady || page.state.error) throw new Error(ErrorCode.annotationPageUnavailable)
    if (!page.annotations || page.annotations.isDisposed) {
      page.annotationReady ??= (async () => {
        const { BrowserAnnotationSession } = await import('./browser/annotation-session')
        const controller = new BrowserAnnotationSession(owner, { ...page.scope, tabId: page.tabId }, page.view.webContents,
          capture => this.options.storeAnnotationCapture(page.scope,capture),
          event => { if (!owner.isDestroyed()) owner.webContents.send('workspace:browser:annotation-event',event) },
          (id,itemId) => { if (!owner.isDestroyed()) owner.webContents.send('workspace:browser:annotation-marker',{ ...page.scope, tabId: page.tabId, id, itemId }) }, () => this.options.locale())
        try { await controller.initialize() } catch (error) { controller.dispose(); throw error }
        if (this.pages.get(this.key(owner,scope)) !== page || !page.nativeVisible) { controller.dispose(); throw new Error(ErrorCode.annotationPageUnavailable) }
        page.annotations = controller
        if (page.annotationBounds) controller.layout(page.annotationBounds)
        return controller
      })()
      try { await page.annotationReady } finally { page.annotationReady = undefined }
    }
    if (command.type === 'start') page.preserveHostFocus = false
    await page.annotations!.command(command)
  }
  async syncAnnotations(owner: WorkspaceOwner, scope: WorkspaceScope, annotations: BrowserAnnotation[]) {
    await Promise.all([...this.pages.values()].filter(page => page.owner === owner && page.scope.accountId === scope.accountId && page.scope.sessionId === scope.sessionId).map(async page => page.annotations?.sync(annotations)))
  }

  async markAnnotations(owner: WorkspaceOwner, scope: BrowserTarget, annotation: import('@monkeyai/protocol').BrowserAnnotation) {
    const page = this.pages.get(this.key(owner, scope))
    if (!page || page.view.webContents.isDestroyed()) return false
    return markBrowserAnnotations(page.view.webContents, annotation, itemId => {
      if (!owner.isDestroyed()) owner.webContents.send('workspace:browser:annotation-marker', { ...scope, id: annotation.id, itemId })
    })
  }
  async pickAnnotation(owner: WorkspaceOwner, scope: BrowserTarget) {
    const page = this.pages.get(this.key(owner, scope))
    if (!page?.nativeVisible || !page.state.documentReady || page.state.error || page.view.webContents.isDestroyed()) throw new Error(ErrorCode.annotationPageUnavailable)
    return pickBrowserAnnotation(page.view.webContents)
  }
  async captureAnnotation(owner: WorkspaceOwner, scope: BrowserTarget) {
    const page = this.pages.get(this.key(owner, scope))
    if (!page?.nativeVisible || page.view.webContents.isDestroyed()) throw new Error(ErrorCode.annotationPageUnavailable)
    return captureBrowserAnnotation(page.view.webContents)
  }
  cancelAnnotation(owner: WorkspaceOwner, scope: BrowserTarget) {
    const page = this.pages.get(this.key(owner, scope))
    if (page && !page.view.webContents.isDestroyed()) cancelBrowserAnnotation(page.view.webContents)
  }

  async capture(owner: WorkspaceOwner, scope: BrowserTarget): Promise<string> {
    const page = this.pages.get(this.key(owner, scope))
    if (!page || page.view.webContents.isDestroyed()) throw new Error(ErrorCode.browserUnavailable)
    const image = await page.view.webContents.capturePage()
    if (image.isEmpty()) throw new Error(ErrorCode.browserUnavailable)
    return 'data:image/jpeg;base64,' + image.toJPEG(80).toString('base64')
  }

  contents(owner: WorkspaceOwner, scope: BrowserTarget): WebContents {
    this.hydrate(owner, scope)
    return this.ensure(owner, scope).view.webContents
  }

  /** 普通新标签加入页签栏，但不挂载视图、切换选中页或抢焦点。 */
  openTab(owner: WorkspaceOwner, scope: BrowserTarget, url: string): BrowserState {
    this.hydrate(owner, scope)
    this.ensure(owner, scope).userOpened = true
    return this.navigate(owner, scope, url)
  }

  navigate(owner: WorkspaceOwner, scope: BrowserTarget, input: string, navigationId?: number, options?: LoadURLOptions): BrowserState {
    const url = browserUrl(input)
    this.hydrate(owner, scope)
    const page = this.ensure(owner, scope)
    page.state.documentId = undefined
    page.state.url = url
    if (navigationId !== undefined) page.state.navigation = { id: navigationId, url }
    page.state.error = undefined
    page.state.loading = true
    page.state.documentReady = false
    this.setPageVisible(page, page.visible && url !== 'about:blank')
    // 加载前记录主界面是否持有输入；检索会连续导航，每次都要按需交还。
    page.preserveHostFocus = owner.isFocused() && owner.webContents.isFocused()
    page.loaded = page.view.webContents.loadURL(url, options).then(() => this.restoreHostFocus(page)).catch(() => {}) // did-fail-load 提供页面级错误
    this.persist(owner, scope)
    return { ...page.state }
  }

  action(owner: WorkspaceOwner, scope: BrowserTarget, action: BrowserAction): BrowserState {
    const page = this.ensure(owner, scope),
      contents = page.view.webContents
    if (action === 'back') {
      if (page.view.canGoBack()) page.view.goBack()
    } else if (action === 'forward') {
      if (page.view.canGoForward()) page.view.goForward()
    } else if (action === 'reload') contents.reload()
    else if (action === 'stop') contents.stop()
    else if (action === 'download') {
      const url = contents.getURL()
      if (url && url !== 'about:blank') contents.downloadURL(url)
    } else throw new Error(ErrorCode.invalidBrowserAction)
    return { ...page.state }
  }

  async openExternal(owner: WorkspaceOwner, scope: BrowserTarget, expectedUrl: string, assertScope: () => void): Promise<void> {
    const key = this.key(owner, scope), page = this.pages.get(key)
    const assertPage = () => {
      assertScope()
      if (!page || owner.isDestroyed() || this.pages.get(key) !== page || page.view.webContents.isDestroyed() || page.view.webContents.getURL() !== expectedUrl) throw new Error(ErrorCode.invalidBrowserUrl)
    }
    assertPage()
    const parsed = new URL(browserUrl(expectedUrl))
    let destination = parsed.href, localPath: string | undefined
    if (parsed.protocol === 'file:') {
      localPath = await browserLocalFile(expectedUrl, await this.options.workspace(page!.scope))
      if (![fileURLToPath(parsed), localPath].every(path => /^\.html?$/i.test(extname(path)))) throw new Error(ErrorCode.invalidBrowserUrl)
      const canonical = pathToFileURL(localPath)
      canonical.search = parsed.search
      canonical.hash = parsed.hash
      destination = canonical.href
    } else if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error(ErrorCode.invalidBrowserUrl)
    await this.options.openExternal(destination, async () => {
      assertPage()
      // 默认浏览器查询期间文件或会话可能失效；在实际唤起前重新核验。
      if (localPath && await browserLocalFile(destination, await this.options.workspace(page!.scope)) !== localPath) throw new Error(ErrorCode.invalidBrowserUrl)
      assertPage()
    })
  }

  private confirmedPage(owner: WorkspaceOwner, scope: BrowserTarget, url: string, documentId: string): Page | undefined {
    const page = this.pages.get(this.key(owner, scope))
    if (!page || !documentId || page.state.documentId !== documentId || !/^https?:/.test(url) || owner.isDestroyed()) return
    const contents = page.view.webContents
    if (contents && !contents.isDestroyed() && contents.getURL() === url) return page
  }

  reloadDocument(owner: WorkspaceOwner, scope: BrowserTarget, url: string, documentId: string): boolean {
    const page = this.confirmedPage(owner, scope, url, documentId)
    if (!page) return false
    page.view.webContents.reload()
    // 原生导航通知可能稍后才到；同一次点击许可不能再次重载。
    if (page.state.documentId === documentId) page.state.documentId = undefined
    return true
  }

  chromeProfile() {
    return chromeProfileSummary()
  }

  confirmedBrowserSession(owner: WorkspaceOwner, scope: BrowserTarget, url: string, documentId: string) {
    const page = this.confirmedPage(owner,scope,url,documentId)
    if (!page) throw new Error(ErrorCode.invalidBrowserUrl)
    return page.view.webContents.session
  }

  profileHistory(owner: WorkspaceOwner, scope: BrowserTarget, url: string, profileId: string, documentId: string) {
    if (!this.confirmedPage(owner, scope, url, documentId)) throw new Error(ErrorCode.invalidBrowserUrl)
    return readProfileHistory(profileId)
  }

  async importChromeCookies(owner: WorkspaceOwner, scope: BrowserTarget, pageUrl: string, profileId: string, documentId: string): Promise<import('@monkeyai/host-bridge').ChromeImportResult> {
    const page = this.confirmedPage(owner, scope, pageUrl, documentId)
    if (!page) throw new Error(ErrorCode.invalidBrowserUrl)
    const assertCurrent = () => { if (this.confirmedPage(owner, scope, pageUrl, documentId) !== page) throw new Error(ErrorCode.invalidBrowserUrl) }
    const held = new Set<string>()
    const claim = (domain: string) => {
      const lock = JSON.stringify([scope.accountId, domain.toLowerCase().replace(/^\./, '').replace(/\.$/, '')])
      if (this.chromeImportLocks.has(lock) && !held.has(lock)) return false
      held.add(lock)
      this.chromeImportLocks.add(lock)
      return true
    }
    const busy = { imported: 0, skipped: 0, issue: 'busy' } as const
    const hostname = new URL(pageUrl).hostname.toLowerCase().replace(/\.$/, '')
    // 读取之前就保留整站；公共托管平台的不同租户不共享登录状态。
    const site = getDomain(hostname, { allowPrivateDomains: true }) ?? hostname
    if (!claim(site)) return busy
    let imported = 0, total = 0
    try {
      const result = await readChromeCookies(pageUrl, profileId, { decryptWindowsKey: decryptDpapi })
      assertCurrent()
      if (!result) return { imported: 0, skipped: 0, profileUnavailable: true }
      const { cookies, skipped } = result
      // 不同子域也可能写同一个父域 Cookie。在任何写入前同步取得所有需要的锁。
      for (const cookie of cookies) if (cookie.domain && !claim(cookie.domain)) return busy
      total = cookies.length + skipped
      const store = page.view.webContents.session.cookies
      for (const cookie of cookies) {
        assertCurrent()
        try { await store.set(cookie); imported++ } catch { /* Unsupported entries do not block the rest. */ }
      }
      if (imported) await store.flushStore()
      assertCurrent()
      return { imported, skipped: total - imported }
    } catch (error) {
      // 写入已对共享浏览器分区可见；刷新到磁盘失败也不意味着可以安全重试。
      if (imported) return { imported, skipped: total - imported, issue: 'interruptedAfterWrite' }
      throw error
    } finally {
      for (const lock of held) this.chromeImportLocks.delete(lock)
    }
  }

  forgetSession(accountId: string, sessionId: string): void {
    this.release(accountId, sessionId)
    this.options.removeWorkspace({ accountId, sessionId })
  }

  release(accountId?: string, sessionId?: string, ownerId?: number): void {
    this.popups.release(accountId, sessionId, ownerId)
    for (const [key, page] of this.pages) {
      if ((accountId && page.scope.accountId !== accountId) || (sessionId && page.scope.sessionId !== sessionId) || (ownerId && page.ownerId !== ownerId)) continue
      this.hydrated.delete(this.workspaceKey(page.owner, page.scope))
      this.saved.delete(this.workspaceKey(page.owner, page.scope))
      this.pages.delete(key)
      page.annotations?.dispose()
      page.view.dispose()
    }
  }

  retainAccount(accountId: string | null): void {
    this.popups.retainAccount(accountId)
    for (const page of [...this.pages.values()]) if (page.scope.accountId !== accountId) this.release(page.scope.accountId)
  }

  async removeAccount(accountId: string): Promise<void> {
    this.release(accountId)
    forgetBrowserPermissions(accountId)
    const isolated = session.fromPartition('persist:monkeyai-browser-' + accountId)
    await Promise.all([isolated.clearStorageData(), isolated.clearCache(), isolated.closeAllConnections()])
  }
}
