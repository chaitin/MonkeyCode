/**
 * [INPUT]: 依赖 Electron 生命周期、已安装平台、账号与运行时、隔离设备工作台、界面协议、服务器证书策略及原生恢复策略。
 * [OUTPUT]: 启动宿主，在同窗口切换或独立窗口承载工作台并恢复界面缩放；新设备窗口在当前窗口所在屏幕错开，装配原生接口与退出清理；
 * 原生标题栏与页面共用高度；Windows / Linux 标题栏按钮按宿主采用透明或主题实色底色，符号色跟随主题；Windows 会话结束时这次退出不安装更新（只是要求关闭应用时不算），更新安装与数据位置迁移互斥。
 * [POS]: 桌面主进程装配入口；数据目录在 ready 前定下，安全存储检测和恢复界面不依赖 renderer 或 runtime。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  app,
  autoUpdater as nativeAutoUpdater,
  BrowserWindow,
  crashReporter,
  Menu,
  nativeImage,
  nativeTheme,
  protocol,
  screen,
  shell,
  Tray,
  dialog,
  type OpenDialogOptions,
} from 'electron'
import { ErrorCode, type DeviceTarget } from '@monkeyai/protocol'
import { DESKTOP_TITLEBAR_HEIGHT } from '@monkeyai/host-bridge'
import { fileAttachments, PastedAttachments } from './attachments'
import { attachmentDestination, remoteAttachmentPreview, setupUploads } from './uploads'
import { setupFiles } from './files'
import { setupAppLinks } from './app-links'
import { fetchRemoteImage, saveImage } from './images'
import { saveFile } from './file-save'
import { encodeCapture } from './capture'
import { HTML_PREVIEW_SCHEME } from './html-preview'
import { handle, integer, none, rendererAlive, text, trustedWindow } from './ipc'
import { setDesignMediaOrigins } from './design-csp'
import { flushLogs, setupDiagnosticsIpc, setupLogging, writeLog } from './logging'
import { desktopPlatform } from '../platform'
import { fetchWithServerCertificate, setupWorkbenchCertificates } from './server-certificates'
import { isTrustedNavigation, WEB_SCHEME, WEB_URL, webOrigin } from './web-security'
import { createWebProtocolHandler } from './web-protocol'
import { createWebPayloadRecovery, webPayloadDialog } from './web-payload'
import { setupWorkspaceHost } from './workspace-host'
import { setupBrowserControl } from './browser/setup'
import { setupAccounts, setLoginStorageUnavailableHandler } from './accounts'
import { configureSecureStorage } from './credentials'
import { installLinuxDesktopEntry, linuxDesktopEntryStatus, promptLinuxDesktopEntry } from './desktop-entry'
import { launchPasswordStore, showSecureStorageHelp } from './secure-storage-dialog'
import { setupHotkeys } from './hotkeys'
import { resourcesDir } from './paths'
import { bindRuntimeTarget, releaseRuntimeTarget, runtimeStatus, setRuntimeEndpointListener, setupRuntime, syncRuntimeToAccount } from './runtime'
import { setupDeviceAccess } from './device-access'
import { setupPairing } from './pairing'
import { setupRuntimeInstaller } from './runtime-installer'
import { setupAccountRequests } from './account-requests'
import { setupDeviceDirectory } from './device-directory'
import { deviceSession } from './device-session'
import { DeviceWorkbench } from './device-workbench'
import { followUiScale } from './ui-scale'
import { DeviceWorkbenches } from './device-workbenches'
import type { WorkspaceOwner } from './workbench-owner'
import { addAccountChangeListener, currentAccount } from './accounts'
import { setDesignRuntime, setupDesignProvider } from './design-provider'
import { onPrefsChanged, readPrefs, setupPrefs } from './prefs'
import { initialRecoveryState, recordRendererCrash, recoveryAction } from './renderer-recovery'
import { productName, resolveLocale } from './locale'
import { applyApplicationMenu } from './app-menu'
import { editCommand, imagePoint } from './edit-commands'
import { trayMenuTemplate } from './tray-menu'
import { sessionEnding, setupUpdater, type UpdaterHandle } from './updater'
import { setupSessionNotifications } from './session-notifications'
import { persistFileAccess, restoreProjectAccess } from './ohos-file-access'
import { deviceName, osName as platformOsName, osVersion } from './os-info'
import { listSystemFonts } from './fonts'
import { locationPaths, resolveStartup, type Startup } from './data-location'
import { runMigration, runRecovery } from './data-migration'
import { migrationScheduled, setupDataStorage } from './data-storage'
import { titleBarOverlayColors } from './titlebar-colors'
import { setupOhosTitlebar } from './titlebar-ohos'

// 主进程负责窗口、账号凭据、运行时、原生工作区和更新；界面由 apps/web 提供。

const platform = desktopPlatform()
configureSecureStorage()

protocol.registerSchemesAsPrivileged([
  { scheme: WEB_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: HTML_PREVIEW_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
])

const webDir = app.isPackaged ? join(process.resourcesPath, 'web') : resolve(__dirname, '../../../web', platform.webDist)
const webDevUrl = app.isPackaged ? undefined : process.env.MONKEYAI_WEB_URL
if (webDevUrl && !isTrustedNavigation(webDevUrl, webDevUrl)) throw new Error('MONKEYAI_WEB_URL must be an HTTP(S) URL without credentials')

// 开发期排查用：设置 MONKEYAI_DEBUG_PORT 后可以用 Chrome DevTools 协议连渲染进程（堆快照、DOM 计数）
if (!app.isPackaged && process.env.MONKEYAI_DEBUG_PORT) app.commandLine.appendSwitch('remote-debugging-port', process.env.MONKEYAI_DEBUG_PORT)

let mainWindow: BrowserWindow | null = null
let mainWorkbench: DeviceWorkbench | null = null
const workbenches = new DeviceWorkbenches({
  local: () => {
    if (!mainWindow || mainWindow.isDestroyed() || !mainWorkbench || mainWorkbench.isDestroyed()) createWindow()
    return mainWorkbench!
  },
  window: target => createWindow(target, true),
  page: createDeviceWorkbench,
})

// 主窗口 show 之后留给合成器一帧的时间再弹原生对话框（见 onReady 里的 .desktop 提示）
const DESKTOP_ENTRY_PROMPT_DELAY_MS = 400
const DEVICE_WINDOW_OFFSET = 32

// 三个平台都不显示系统标题栏的名字（Windows / Linux 还有图标）：标题栏交给页面（见 web 的 .app-titlebar），原生按钮以 overlay 保留。
// 按钮区按宿主选择透明或主题实色，符号色跟随页面主题。macOS 的红绿灯由系统绘制，没有颜色可设。
const THEMED_TITLE_BAR = process.platform !== 'darwin'
const titleBarColors = () => titleBarOverlayColors(readPrefs().theme, nativeTheme.shouldUseDarkColors, platform.titleBarOverlayBackground)
let workspaceHost: ReturnType<typeof setupWorkspaceHost> | null = null
let tray: Tray | null = null
let quitting = false
let updater: UpdaterHandle | null = null
const payloadRecovery = createWebPayloadRecovery({
  prompt: promptWebPayloadRecovery,
  reload: () => {
    if (quitting || !mainWorkbench || mainWorkbench.isDestroyed()) return
    writeLog('info', 'main', 'retrying main window after web payload failure')
    void mainWorkbench.webContents.loadURL(webDevUrl ?? WEB_URL).catch(error => writeLog('error', 'main', `web payload reload failed: ${String(error)}`))
  },
  update: () => { if (!quitting) updater?.check() },
  quit: () => app.quit(),
})

function showMainWindow(): void {
  if (!mainWindow) {
    createWindow()
    return
  }
  // 资源不可读或渲染进程消失时，用户主动唤起会重试；正常唤起只恢复窗口。
  if (!payloadRecovery.retry() && mainWorkbench && !mainWorkbench.isDestroyed() && !rendererAlive(mainWorkbench)) mainWorkbench.webContents.reload()
  workbenches.showMain()
}

function createWindow(target?: DeviceTarget, empty = false): BrowserWindow {
  const account = currentAccount()
  if (target && !account) throw new Error(ErrorCode.noActiveAccount)
  const reference = target ? BrowserWindow.getFocusedWindow() ?? mainWindow : null
  const referenceBounds = reference && !reference.isDestroyed() ? reference.getBounds() : null
  // Electron 在 macOS 上的默认居中按整屏 frame 算，不扣菜单栏，配上 titleBarStyle: 'hidden' 还会再上移，
  // 位置按工作区算，x/y 成对给；设备窗口跟随当前屏幕，并为错开预留空间。
  const { x: areaX, y: areaY, width: areaWidth, height: areaHeight } = (referenceBounds ? screen.getDisplayMatching(referenceBounds) : screen.getPrimaryDisplay()).workArea
  const minWidth = Math.min(960, areaWidth), minHeight = Math.min(600, areaHeight)
  const offset = referenceBounds ? DEVICE_WINDOW_OFFSET : 0
  const width = Math.min(1440, Math.max(minWidth, areaWidth - offset))
  const height = Math.min(900, Math.max(minHeight, areaHeight - offset))
  const position = (previous: number | undefined, start: number, available: number, size: number) => {
    if (previous === undefined) return Math.round(start + (available - size) / 2)
    const end = start + available - size
    // 两侧都不足 32 像素时仍利用剩余空间；距离相同时优先右下方。
    const forward = Math.min(previous + offset, end), backward = Math.max(previous - offset, start)
    const shifted = forward - previous >= previous - backward ? forward : backward
    return Math.round(Math.max(start, Math.min(shifted, end)))
  }
  const win = new BrowserWindow({
    x: position(referenceBounds?.x, areaX, areaWidth, width),
    y: position(referenceBounds?.y, areaY, areaHeight, height),
    width,
    height,
    minWidth,
    minHeight,
    show: false,
    // 页面载入后由 index.html 的 <title> 和 web 的品牌 hook 接管；界面文件读不出来时窗口只剩这个标题，所以也按语言给
    title: target ? `${target.name} · ${productName(resolveLocale(readPrefs().locale, app.getLocale()))}` : productName(resolveLocale(readPrefs().locale, app.getLocale())),
    ...(process.platform === 'linux' ? { icon: join(resourcesDir, 'icon.png') } : {}),
    titleBarStyle: 'hidden',
    titleBarOverlay: { ...(THEMED_TITLE_BAR ? titleBarColors() : {}), height: DESKTOP_TITLEBAR_HEIGHT },
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  if (!target) mainWindow = win
  // 页面标题只由当前工作台更新，后台本机页面不能覆盖远程设备标题。
  win.on('page-title-updated', event => event.preventDefault())
  let owner: DeviceWorkbench | null = null
  if (!empty) {
    const preferences = {
      ...(target && account ? { session: deviceSession(account.id, target, account.server.url, webDir, webDevUrl) } : {}),
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    }
    owner = new DeviceWorkbench(win, preferences, value => workbenches.activate(value), target?.name, !target)
    if (!target) mainWorkbench = owner
    workspaceHost?.attach(owner)
    owner.setVisible(true)
  }

  owner?.webContents.once('did-finish-load', () => { if (owner && !quitting) workbenches.activate(owner) })
  win.on('closed', () => {
    if (mainWindow === win) { mainWindow = null; mainWorkbench = null }
  })
  // Windows 关机或注销：系统会在退出途中结束进程，这时启动的安装器装不完。收进托盘的窗口同样收到这个事件。
  // 只是重启管理器要求关闭应用（close-app）时会话并不结束，不管；Electron 22 不给原因，由更新器过一阵自己恢复
  win.on('session-end', event => {
    const reasons = (event as { reasons?: unknown } | undefined)?.reasons
    if (Array.isArray(reasons) && reasons.length > 0 && reasons.every(reason => reason === 'close-app')) return
    writeLog('info', 'main', `windows session is ending (${Array.isArray(reasons) ? reasons.join(',') : 'no reason given'}); updates will not be installed on this quit`)
    sessionEnding()
  })
  if (THEMED_TITLE_BAR) {
    // 冰川蓝/浅色、磨砂灰/深色共用同一套系统明暗，nativeTheme 不一定会再发 updated，偏好里的主题也要单独跟上。
    const applyTitleBarColors = () => { if (!win.isDestroyed()) win.setTitleBarOverlay(titleBarColors()) }
    nativeTheme.on('updated', applyTitleBarColors)
    const unsubscribePrefs = onPrefsChanged((_next, patch) => { if (Object.hasOwn(patch, 'theme')) applyTitleBarColors() })
    win.on('closed', () => { nativeTheme.off('updated', applyTitleBarColors); unsubscribePrefs() })
  }
  // Windows / Linux 的菜单画在窗口顶部，视觉上不要；只隐藏不删除，菜单里的快捷键才不会跟着没。
  // DevTools 和重新加载全部由默认菜单的 accelerator 提供（Ctrl+Shift+I、Ctrl+R），不再手动补 F12 / F5。
  if (process.platform !== 'darwin') win.setMenuBarVisibility(false)
  // 关窗只是收进托盘，应用继续常驻；真正退出走托盘菜单或 Cmd+Q
  win.on('close', (event) => {
    if (quitting || target) return
    event.preventDefault()
    win.hide()
  })
  if (owner) {
    configureWorkbench(owner)
    void owner.webContents.loadURL(webDevUrl ?? WEB_URL).catch(error => writeLog('error', 'main', `application workbench load failed: ${String(error)}`))
  }
  return win
}

function createDeviceWorkbench(window: BrowserWindow, target: DeviceTarget): DeviceWorkbench {
  const account = currentAccount()
  if (!account) throw new Error(ErrorCode.noActiveAccount)
  const preferences = {
    session: deviceSession(account.id, target, account.server.url, webDir, webDevUrl),
    preload: join(__dirname, '../preload/index.js'),
    sandbox: true, contextIsolation: true, nodeIntegration: false,
  }
  const owner = new DeviceWorkbench(window, preferences, value => workbenches.activate(value), target.name)
  try { bindRuntimeTarget(owner.webContents, target) }
  catch (error) { owner.dispose(); throw error }
  owner.once('closed', () => releaseRuntimeTarget(owner.webContents))
  workspaceHost?.attach(owner)
  configureWorkbench(owner)
  void owner.webContents.loadURL(webDevUrl ?? WEB_URL).catch(error => writeLog('error', 'main', `device workbench load failed: ${String(error)}`))
  return owner
}

function configureWorkbench(win: WorkspaceOwner): void {
  const refreshCertificates = setupWorkbenchCertificates(win.webContents, () => currentAccount()?.server.url)
  const refresh = () => { void refreshCertificates().catch(error => writeLog('error', 'main', `workbench network reset failed: ${String(error)}`)) }
  const stopObserving = addAccountChangeListener(refresh)
  win.webContents.once('destroyed', stopObserving)
  refresh()
  followUiScale(win.webContents)
  // 每个工作台独立校验页面导航；预览网页不取得应用 preload 或宿主权限。
  const openExternalOnly = (url: string) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalOnly(url)
    return { action: 'deny' }
  })
  const preventUntrustedNavigation = (event: { preventDefault(): void }, url: string) => {
    if (isTrustedNavigation(url, webDevUrl)) return
    event.preventDefault()
    openExternalOnly(url)
  }
  win.webContents.on('will-navigate', preventUntrustedNavigation)
  win.webContents.on('will-redirect', (event, url, _inPlace, isMainFrame) => {
    if (isMainFrame) preventUntrustedNavigation(event, url)
  })
  // 主界面的子 frame 不能跳转到网络或宿主页面；HTML 预览使用独立的原生视图。
  desktopPlatform().protectFrames(win.webContents.id)
  watchRenderer(win)
  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) payloadRecovery.loading()
  })
}

/**
 * 渲染进程没了（崩溃、OOM、被杀）时 BrowserWindow 和 WebContents 都还在，窗口只剩一片白，而且永远不会自己好：
 * 关窗只是收进托盘，窗口不会重建，之后每次唤起看到的都是这个死壳。这里记下原因并按策略恢复。
 * 导航错误和假死只记日志；本地界面文件的读取恢复由协议层负责。
 */
function watchRenderer(win: WorkspaceOwner): void {
  let recovery = initialRecoveryState()
  win.webContents.on('render-process-gone', (_event, details) => {
    writeLog('error', 'main', `renderer process gone: ${details.reason} (exit code ${details.exitCode})`)
    if (quitting || win.isDestroyed() || win.webContents.isDestroyed()) return
    recovery = recordRendererCrash(recovery, Date.now())
    const action = recoveryAction(recovery)
    if (action === 'stop') {
      writeLog('error', 'main', `renderer crashed ${recovery.crashes} times in a row; giving up automatic recovery until the window is shown again`)
      return
    }
    // 原地重载保留当前页面；紧接着又崩就退回首页，不再恢复上次会话（那一页的内容可能就是原因）
    writeLog('info', 'main', action === 'reload' ? 'reloading renderer' : 'reloading renderer at the home page')
    if (action === 'reload') win.webContents.reload()
    else void win.webContents.loadURL(webDevUrl ?? WEB_URL)
  })
  win.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    // -3 是 ERR_ABORTED：导航被新的导航或我们自己的拦截取消，不是失败
    if (isMainFrame && code !== -3) writeLog('error', 'main', `main window failed to load ${url}: ${description} (${code})`)
  })
  win.webContents.on('unresponsive', () => writeLog('warn', 'main', 'renderer is unresponsive'))
  win.webContents.on('responsive', () => writeLog('info', 'main', 'renderer is responsive again'))
}

/** 托盘菜单按当前语言和更新状态生成；语言在设置页改了、更新状态变了都要重建 */
function applyTrayMenu(status = updater?.getStatus()): void {
  const locale = resolveLocale(readPrefs().locale, app.getLocale())
  const actions = {
    show: showMainWindow,
    quit: () => app.quit(),
    // 点了就得有回执：窗口叫到前台，更新弹窗随状态里的提醒自己打开（渲染进程起不来时退回托盘菜单的标签）
    checkUpdate: () => { showMainWindow(); updater?.check() },
    downloadUpdate: () => updater?.download(),
    installUpdate: () => updater?.install(),
    ...(process.platform === 'linux' ? { secureStorageHelp: () => { void showSecureStorageHelp() } } : {}),
  }
  // 更新器没真正启用时（更新源缺失或配置有误）check/download/install 都是空实现，这一项不能出现在菜单里
  // 鸿蒙的系统托盘会在应用菜单后追加自己的「退出」，见 tray-menu.ts 的 quitInMenu
  const quitInMenu = (process.platform as string) !== 'ohos'
  tray?.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate(locale, actions, updater?.active ? status : undefined, quitInMenu)))
}

// 资源重试耗尽后使用原生界面；窗口关联保证提示不会被随后显示的白屏盖住。
async function promptWebPayloadRecovery(): Promise<'retry' | 'update' | 'quit'> {
  const state = updater?.getStatus().state
  const canUpdate = updater?.active === true && state !== 'unsupported' && state !== 'unconfigured'
  const { retryIndex, updateIndex, ...options } = webPayloadDialog(resolveLocale(readPrefs().locale, app.getLocale()), canUpdate)
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  const messageBox = { ...options, type: 'error' as const, defaultId: retryIndex, noLink: true }
  parent?.show()
  const { response } = await (parent ? dialog.showMessageBox(parent, messageBox) : dialog.showMessageBox(messageBox))
  return response === retryIndex ? 'retry' : response === updateIndex ? 'update' : 'quit'
}

/** 只跟语言走的原生表面：托盘提示和应用菜单。托盘菜单另有更新状态触发，分开重建 */
function applyLocaleSurfaces(): void {
  const locale = resolveLocale(readPrefs().locale, app.getLocale())
  tray?.setToolTip(productName(locale))
  applyApplicationMenu(locale)
}

function createTray(): void {
  // 三平台统一用彩色图（不走 macOS template 的单色反色）；createFromPath 会自动带上 @2x
  const icon = nativeImage.createFromPath(join(resourcesDir, 'tray', 'tray.png'))
  tray = new Tray(icon)
  applyTrayMenu()
  applyLocaleSurfaces()
  onPrefsChanged((_next, patch) => {
    if (!Object.hasOwn(patch, 'locale')) return
    applyTrayMenu()
    applyLocaleSurfaces()
  })
  // Windows / Linux 左键点击直接唤起窗口；macOS 左键弹出菜单
  tray.on('click', () => {
    if (process.platform !== 'darwin') showMainWindow()
  })
}

// ready 前区分应用名称和数据目录；Electron 用应用名称命名系统钥匙串。
// 数据目录按宿主指定的环境变量（测试、多开）→ 位置记录 → 默认位置决定（data-location.ts）。
// 开发版改了应用名，Electron 的默认 userData 不跟着变，默认位置要自己拼。
// 位置记录放在任何数据目录之外：Windows 上是 %LOCALAPPDATA%\MonkeyAI\（不随漫游配置文件到别的机器），其他平台在默认数据目录旁边。
if (!app.isPackaged) app.setName(platform.appName + ' Dev')

/**
 * Electron 的 appData 在鸿蒙适配层里没有实现（`app.getPath('appData')` 抛
 * Failed to get 'appData' path），而位置记录必须放在任何数据目录之外。
 * 鸿蒙的 userData 在 <沙箱>/base/files，取它的上一级正好是沙箱根，语义对得上；
 * 位置记录本身也不使用：鸿蒙上数据目录不可改（没有自定义数据位置的功能）。
 */
function appDataDirectory(): string {
  try {
    return app.getPath('appData')
  } catch {
    return join(app.getPath('userData'), '..')
  }
}

const appData = appDataDirectory()
const defaultDataDir = app.isPackaged ? app.getPath('userData') : join(appData, app.getName())
const location = locationPaths({ platform: process.platform, localAppData: process.env.LOCALAPPDATA, appData, name: app.getName() })
const dataPaths = { defaultDir: defaultDataDir, locationFile: location.file, recoveryDir: location.recoveryDir }
function resolveDataStartup(): Startup {
  try {
    return resolveStartup({ env: process.env[platform.userDataEnvironment], defaultDir: defaultDataDir, ...location })
  } catch (error) {
    // 连位置记录都读写不了（多半是系统盘满了）：说明原因后退出，不带着一个猜出来的目录启动
    dialog.showErrorBox(platform.appName, `${platform.appName} cannot start: ${error instanceof Error ? error.message : String(error)}`)
    return process.exit(1)
  }
}
const startup = resolveDataStartup()
if (startup.userData !== app.getPath('userData')) app.setPath('userData', startup.userData)
// 应用名和数据目录定好之后再开文件日志：日志目录跟着应用名走，之后的 console 输出都进文件
setupLogging()
// 崩溃转储只留在本机（userData/Crashpad），不上传：渲染进程再消失时能从 dump 和 main.log 里分清是 OOM 还是崩溃
crashReporter.start({ uploadToServer: false })
// GPU、运行时这类子进程没了也记一笔：渲染进程白屏往往不是孤立事件，要能和同一时刻的其它崩溃对上
app.on('child-process-gone', (_event, details) => {
  const name = details.name ?? details.serviceName
  writeLog(details.reason === 'clean-exit' ? 'info' : 'error', 'main', `${details.type} process${name ? ` ${name}` : ''} gone: ${details.reason} (exit code ${details.exitCode})`)
})

// 迁移数据、数据位置不可用这两种启动只显示自己的窗口，结束后重启；不注册协议、不拉起运行时和主窗口。
// 单实例：再次启动只唤起已有窗口，不起第二套壳和运行时。
// 拿不到锁的实例只退出，不注册协议、不拉起运行时；quit 是异步的，ready 可能先到。
if (startup.kind === 'migrate') {
  runMigration(startup, dataPaths)
} else if (startup.kind === 'recover') {
  runRecovery(startup, dataPaths)
} else if (!app.requestSingleInstanceLock()) {
  writeLog('info', 'main', 'another instance is already running, quitting')
  app.quit()
} else {
  app.on('second-instance', showMainWindow)
  void app.whenReady().then(onReady)
  setupAppLinks(showMainWindow, { scheme: platform.appScheme, developmentScheme: platform.developmentAppScheme })
}

function onReady(): void {
  handle('app:info', none, () => ({
    features: platform.features,
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    runtime: runtimeStatus(),
    packaged: app.isPackaged,
    userDataDir: app.getPath('userData'),
  }))
  handle('fonts:list', none, () => listSystemFonts())
  setupDataStorage({ source: startup.kind === 'env' ? 'env' : startup.kind === 'normal' ? startup.source : 'default', ...dataPaths, updateInstalling: () => updater?.getStatus().state === 'installing' })
  // Linux Wayland 的窗口图标要 .desktop，AppImage 不自带系统入口；查询随时可用，安装只在该平台成功
  // 入口与当前进程用同一个后端判断：再启动时 Chromium 未必选得到同一个密钥库
  handle('linux:desktopEntry:status', none, () => linuxDesktopEntryStatus(process.env, process.platform, homedir(), launchPasswordStore()))
  handle('linux:desktopEntry:create', none, () => installLinuxDesktopEntry(undefined, launchPasswordStore()))
  setupDiagnosticsIpc(runtimeStatus, () => ({ osName: platformOsName(), osVersion: osVersion(), hostname: deviceName() }))

  desktopPlatform().registerAppProtocol(WEB_SCHEME, createWebProtocolHandler({
    webDir,
    fetchFile: url => desktopPlatform().fetch(url),
    log: (level, message) => writeLog(level, 'main', message),
    onUnavailable: () => {
      if (!quitting) void payloadRecovery.report().catch(error => writeLog('error', 'main', `web payload recovery dialog failed: ${String(error)}`))
    },
  }))
  // 渲染进程拿到设计资源 config 后上报 origin；CSP 在下一次 HTML 响应时生效
  handle('design:media-origins', (args): [string[]] => {
    const value = args[0]
    if (!Array.isArray(value) || value.length > 8 || value.some(item => typeof item !== 'string' || item.length > 2048)) throw new Error(ErrorCode.invalidDesignOrigins)
    return [value as string[]]
  }, (_event, origins) => {
    setDesignMediaOrigins(origins)
  })
  setupOhosTitlebar()
  setupPrefs()
  setupHotkeys()
  setupAccounts()
  setupBrowserControl(platform.features.browserControl)
  setupRuntime({ webOrigin: webOrigin(webDevUrl), WebSocket: platform.WebSocket, browserControl: platform.features.browserControl })
  setupDeviceAccess()
  setupPairing()
  setupRuntimeInstaller()
  setupAccountRequests()
  setupDeviceDirectory({
    open: (target, newWindow) => workbenches.open(target, newWindow),
    has: target => workbenches.has(target),
    local: () => workbenches.local(),
    close: sender => workbenches.close(sender),
    openSettings: (sender, section) => workbenches.openSettings(sender, section),
    closeSettings: sender => workbenches.closeSettings(sender),
    clear: () => workbenches.clear(),
  })
  setupUploads()
  setupFiles()
  // 设计能力是独立进程：随应用启动，跟着 runtime 的地址重连
  if (platform.features.design) {
    if (!platform.designProviderEntry) throw new Error('Design provider entry is missing')
    setupDesignProvider({ entry: platform.designProviderEntry, version: app.isPackaged ? app.getVersion() : 'dev', expertDir: app.isPackaged ? join(process.resourcesPath, 'design-expert') : join(app.getAppPath(), '../../packages/design-expert') })
  }
  // runtime 就绪后：设计能力重连；鸿蒙还要恢复项目目录的持久授权（见 ohos-file-access.ts）
  setRuntimeEndpointListener((endpoint) => {
    if (platform.features.design) setDesignRuntime(endpoint, currentAccount()?.server.url)
    if (endpoint) void restoreProjectAccess()
  })
  workspaceHost = setupWorkspaceHost(platform.features)
  // 系统对话框以发起请求的窗口为父级，保持模态
  handle('dialog:pickFolder', none, async (event) => {
    const r = await dialog.showOpenDialog(trustedWindow(event), { properties: ['openDirectory', 'createDirectory'] })
    // 鸿蒙上 picker 给的只是临时授权：web_engine 会异步 persist 一次，但那一步失败没人看得见，
    // 这里拿到临时授权还在的时候自己再固定一次，重启后才有东西可激活。
    if (!r.canceled) persistFileAccess(r.filePaths)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  handle('dialog:pickFiles', none, async (event) => {
    const destination = attachmentDestination(event.sender)
    const options: OpenDialogOptions = { properties: ['openFile', 'multiSelections'] }
    const result = await dialog.showOpenDialog(trustedWindow(event), options)
    return result.canceled ? [] : destination(fileAttachments(result.filePaths))
  })
  handle('dialog:pickFolders', none, async (event) => {
    const options: OpenDialogOptions = { properties: ['openDirectory', 'multiSelections'] }
    const result = await dialog.showOpenDialog(trustedWindow(event), options)
    return result.canceled ? [] : result.filePaths
  })
  // 路径与来源的形状由 attachments 自己校验
  const raw = (args: unknown[]): [unknown] => [args[0]]
  handle('attachments:resolve', raw, (event, paths) => attachmentDestination(event.sender)(fileAttachments(paths)))
  const pastedAttachments = new PastedAttachments(app.getPath('temp'))
  handle('attachments:paste', raw, async (event, sources) => {
    const destination = attachmentDestination(event.sender)
    return destination(await pastedAttachments.resolve(sources))
  })
  handle('attachments:preview', raw, (event, uri) => remoteAttachmentPreview(event.sender, text(uri, ErrorCode.attachmentInvalidPaths)))
  handle('images:fetch', raw, (_event, url) => {
    const server = currentAccount()?.server.url
    return fetchRemoteImage(url, (input, init) => fetchWithServerCertificate(input, init, server))
  })
  // 反馈截图：只抓发起请求的窗口自己的画面，页面在调用前已把反馈弹窗收起
  handle('feedback:capture', none, async (event) => encodeCapture(await event.sender.capturePage()))
  // 右键菜单的条目由页面自己画（见 apps/web 的 EditContextMenu），落到剪贴板和撤销栈的动作仍走原生
  handle('edit:command', (args: unknown[]): [ReturnType<typeof editCommand>] => [editCommand(args[0])], (event, command) => {
    event.sender[command]()
  })
  const coordinate = (value: unknown) => integer(value, ErrorCode.invalidRequest, 0, 1_000_000)
  handle('edit:copyImage', (args: unknown[]): [number, number] => [coordinate(args[0]), coordinate(args[1])], (event, x, y) => {
    const contents = event.sender
    const point = imagePoint(x, y, contents.getZoomFactor())
    contents.copyImageAt(point.x, point.y)
  })
  // data URL 与文件名的形状由 saveImage 自己校验
  handle('images:save', (args: unknown[]): [unknown, unknown] => [args[0], args[1]], (event, dataUrl, name) => saveImage(event, dataUrl, name))
  handle('files:save-bytes', (args: unknown[]): [unknown, unknown] => [args[0], args[1]], (event, data, name) => saveFile(event, data, name))
  app.on('will-quit', () => pastedAttachments.dispose())
  void syncRuntimeToAccount()
  // 三个平台都保留 Electron 默认菜单的结构：macOS 的 Cmd+C/V/X/Z/A 和 Cmd+Q 靠它的 role 绑定，去掉菜单这些快捷键会一起失效。
  // 只有应用菜单里带产品名的几项按语言换文案（app-menu.ts，随托盘的语言表面一起装配）。Windows / Linux 不想要窗口顶部那条菜单栏，
  // 改为建窗口时 setMenuBarVisibility(false) 只隐藏不删除，快捷键照常生效。
  createTray()
  // 更新器先于窗口装配，资源持续不可读时原生恢复入口才能检查更新。
  // 迁移排定后不再安装：安装器会结束重启后的迁移窗口，迁移完成后的下一次启动再提供安装
  updater = setupUpdater(applyTrayMenu, { override: process.env[platform.updateUrlEnvironment], canInstall: () => migrationScheduled() ? ErrorCode.dataMigrationPending : undefined })
  createWindow()
  mainWorkbench?.webContents.once('did-finish-load', () => {
    setLoginStorageUnavailableHandler(() => { void showSecureStorageHelp() })
    void showSecureStorageHelp(true)
  })
  // 桌面菜单入口的提示等主窗口真正映射到屏幕之后再弹：Wayland 下原生对话框是独立的顶层窗口，
  // 和主窗口同一时刻提交，合成器会先映射对话框，用户看到的就是「先弹框、答完才出现窗口」。
  mainWindow?.once('show', () => {
    setTimeout(() => {
      if (mainWindow) void promptLinuxDesktopEntry(mainWindow, resolveLocale(readPrefs().locale, app.getLocale()), { passwordStore: launchPasswordStore() })
    }, DESKTOP_ENTRY_PROMPT_DELAY_MS)
  })
  setupSessionNotifications()

  app.on('activate', showMainWindow)
}

app.on('before-quit', () => {
  quitting = true
})
app.on('will-quit', () => flushLogs())
// Squirrel 可能先关窗口再发 before-quit；更新退出不能被“收进托盘”拦下。
nativeAutoUpdater.on('before-quit-for-update', () => { quitting = true })

// 常驻托盘：所有窗口关闭也不退出
app.on('window-all-closed', () => {})

// 终端 kill / 服务管理器发来的信号也走正常退出流程（触发 before-quit，回收运行时）
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => app.quit())
}
