import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  net,
  protocol,
  shell,
  Tray,
  utilityProcess,
  type UtilityProcess,
} from 'electron'
import runtimeEntry from '@monkeyai/runtime?modulePath'
import { setupAccounts } from './accounts'
import { setupPrefs } from './prefs'
import { setupUpdater } from './updater'

// 骨架阶段：main 只做宿主的事——窗口、托盘、拉起运行时、暴露一个只读的 app:info。
// 前端是独立应用 apps/web：开发时加载它的 dev server（MONKEYAI_WEB_URL），
// 否则经 app:// 协议加载它的构建产物（打包后在 Resources/web，未打包时在 ../web/dist）。
// 业务逻辑一律不进这里，见 docs/ARCHITECTURE.md。

const WEB_SCHEME = 'app'
const WEB_HOST = 'monkeyai'
protocol.registerSchemesAsPrivileged([
  { scheme: WEB_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
])

// 开发时从源码目录取，打包后由 electron-builder 的 extraResources 复制到 Resources/
const resourcesDir = app.isPackaged
  ? process.resourcesPath
  : join(__dirname, '../../resources')
const webDir = app.isPackaged ? join(process.resourcesPath, 'web') : resolve(__dirname, '../../../web/dist')
const webDevUrl = app.isPackaged ? undefined : process.env.MONKEYAI_WEB_URL

// app://monkeyai/<path> → webDir/<path>，找不到的路径回落到 index.html（SPA 路由）
function registerWebProtocol(): void {
  protocol.handle(WEB_SCHEME, (request) => {
    const url = new URL(request.url)
    let pathname = decodeURIComponent(url.pathname)
    if (pathname === '/' || !/\.[a-z0-9]+$/i.test(pathname)) pathname = '/index.html'
    const file = resolve(webDir, `.${pathname}`)
    if (!file.startsWith(webDir)) return new Response('forbidden', { status: 403 })
    return net.fetch(pathToFileURL(file).toString())
  })
}

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let runtime: UtilityProcess | null = null
let runtimeStatus: 'starting' | 'ready' | 'exited' = 'starting'
let quitting = false

function startRuntime(): void {
  runtime = utilityProcess.fork(runtimeEntry, [], { serviceName: 'monkeyai-runtime' })
  runtime.on('message', (message: { type?: string }) => {
    if (message?.type === 'ready') {
      runtimeStatus = 'ready'
      console.log('[main] runtime ready')
    }
  })
  runtime.on('exit', (code) => {
    runtimeStatus = 'exited'
    console.log(`[main] runtime exited with code ${code}`)
  })
}

function showMainWindow(): void {
  if (!mainWindow) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'MonkeyAI',
    ...(process.platform === 'linux' ? { icon: join(resourcesDir, 'icon.png') } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  mainWindow = win

  win.on('ready-to-show', () => win.show())
  win.on('closed', () => {
    mainWindow = null
  })
  // 关窗只是收进托盘，应用继续常驻；真正退出走托盘菜单或 Cmd+Q
  win.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    win.hide()
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  void win.loadURL(webDevUrl ?? `${WEB_SCHEME}://${WEB_HOST}/`)
}

function createTray(): void {
  // 三平台统一用彩色图（不走 macOS template 的单色反色）；createFromPath 会自动带上 @2x
  const icon = nativeImage.createFromPath(join(resourcesDir, 'tray', 'tray.png'))
  tray = new Tray(icon)
  tray.setToolTip('MonkeyAI')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示 MonkeyAI', click: showMainWindow },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    ]),
  )
  // Windows / Linux 左键点击直接唤起窗口；macOS 左键弹出菜单
  tray.on('click', () => {
    if (process.platform !== 'darwin') showMainWindow()
  })
}

// 开发版用独立的 userData，和已安装的正式版互不干扰（单实例锁、缓存、配置都按 userData 隔离）。
// MONKEYAI_USER_DATA 可再指定一个目录，用于同时跑多个测试实例。
if (process.env.MONKEYAI_USER_DATA) {
  app.setPath('userData', process.env.MONKEYAI_USER_DATA)
} else if (!app.isPackaged) {
  app.setPath('userData', join(app.getPath('appData'), 'MonkeyAI-dev'))
}

// 单实例：再次启动只唤起已有窗口，不起第二套壳和运行时
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', showMainWindow)
}

void app.whenReady().then(() => {
  ipcMain.handle('app:info', () => ({
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    runtime: runtimeStatus,
  }))

  registerWebProtocol()
  setupPrefs()
  setupAccounts()
  startRuntime()
  createTray()
  createWindow()
  setupUpdater()

  app.on('activate', showMainWindow)
})

app.on('before-quit', () => {
  quitting = true
  runtime?.kill()
})

// 常驻托盘：所有窗口关闭也不退出
app.on('window-all-closed', () => {})

// 终端 kill / 服务管理器发来的信号也走正常退出流程（触发 before-quit，回收运行时）
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => app.quit())
}
