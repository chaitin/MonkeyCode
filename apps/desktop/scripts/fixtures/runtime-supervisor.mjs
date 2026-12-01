/**
 * [INPUT]: 依赖真实 runtime 监督器与启动握手、更新控制器与 NSIS SDK，注入子进程、Electron 事件和文件替身。
 * [OUTPUT]: 提供跨平台监督器夹具与 Windows 更新退出夹具，暴露进程退出时序及模拟安装记录。
 * [POS]: runtime-supervisor 与 updater 回归共用的隔离宿主，更新流程只记录安装器参数。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')
export const desktop = fileURLToPath(new URL('../../src/main/', import.meta.url))
export const userId = '00000000-0000-4000-8000-000000000010'

export async function settleRuntime() {
  for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve))
}

export function loadModule(path, dependencies = {}, hostProcess = process) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', 'process', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module, hostProcess)
  return module.exports
}

// 用替身 child_process.spawn 驱动真实的 runtime.ts：崩溃、ready 状态行、关 stdin、SIGTERM 与强杀都由测试触发。
// 运行时的本机 HTTP 面 token 由 main 生成、随 init 行经 stdin 交过去，所以测试从替身收到的 init 行里读它。
export function runtimeFixture(t, { platform, machineId = '20000000-0000-4000-8000-000000000001', exitOnStop = true, runtimeBin = () => '/bin/monkeyai-runtime', writeLog = () => {}, activateBrowserRuntime = async () => undefined } = {}) {
  let account = { id: userId, user: { id: userId, name: 'User' }, server: { kind: 'private', url: 'https://server.invalid' }, lastUsedAt: '' }
  const children = [], handlers = new Map(), logged = [], capability = { requests: [], connects: [], answer: async () => ({}) }
  let accountChanged = () => {}
  let beforeAccountUpdate = async () => {}
  let logoutHook = async () => false
  let reloadHook = async () => false
  let legacy = null
  const dropped = []
  class Child extends EventEmitter {
    stdout = new EventEmitter()
    stderr = new EventEmitter()
    stdin = {
      lines: [], ended: false, writable: true,
      write: data => { this.stdin.lines.push(String(data)); return true },
      // 真实 Go runtime 收到 EOF 会退出；Windows 只走这条停止路径。
      end: () => {
        this.stdin.ended = true
        if (exitOnStop) queueMicrotask(() => this.crash(0))
      },
      on() {},
    }
    killed = []
    exitCode = null
    signalCode = null
    pid = 4000 + children.length
    kill(signal) {
      this.killed.push(signal)
      if (exitOnStop && signal !== 'SIGKILL') queueMicrotask(() => this.crash(0))
      return true
    }
    /** stdout 上的 ready 状态行；port 为 null 时不带端口 */
    ready(port = 52011, extra = {}) {
      this.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'ready', version: '0.1.0', ...(port === null ? {} : { port }), ...extra }) + '\n'))
    }
    crash(code = 1) { if (this.exitCode !== null) return; this.exitCode = code; this.emit('exit', code) }
    get init() { return JSON.parse(this.stdin.lines[0]) }
  }
  // IPC 只接受主窗口主 frame：连接请求带上主窗口的 webContents
  const webContents = { mainFrame: { url: 'app://monkeyai', processId: 1, routingId: 1 }, isDestroyed: () => false, isCrashed: () => false, postMessage: () => {}, send: () => {} }
  const window = { isDestroyed: () => false, webContents }
  const appEvents = new Map(), quits = []
  const electron = {
    app: { getLocale: () => 'zh-CN', getSystemLocale: () => 'zh-CN', isPackaged: false, getAppPath: () => '/app', getVersion: () => '0.0.0-test', on: (name, handler) => appEvents.set(name, handler), quit: () => quits.push(true) },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    BrowserWindow: { getAllWindows: () => [window], fromWebContents: contents => (contents === webContents ? window : null) },
  }
  const childProcess = { spawn: (bin, args, options) => { const child = new Child(); child.bin = bin; child.args = args; child.options = options; children.push(child); return child } }
  const accounts = {
    currentAccount: () => account, profileDir: id => `/profiles/${id}`, getDataKey: () => 'synthetic-key', accountMachineId: () => machineId,
    legacyCredentials: () => legacy, dropLegacyCredentials: id => dropped.push(id),
    setAccountChangeListener: fn => { accountChanged = fn }, setBeforeAccountUpdate: fn => { beforeAccountUpdate = fn }, setLogoutHook: fn => { logoutHook = fn }, setReloadCredentialsHook: fn => { reloadHook = fn },
  }
  // main 的能力连接：记下 runtime 地址、它发的请求，并能替 runtime 推会话删除
  class CapabilityHost {
    constructor(options) { capability.options = options }
    connect(endpoint) { capability.endpoint = endpoint; capability.connects.push(endpoint) }
    disconnect() { capability.endpoint = null }
    refresh() {}
    request(method, params) { capability.requests.push({ method, params }); return capability.answer(method, params) }
  }
  const hostProcess = Object.create(process)
  Object.defineProperty(hostProcess, 'platform', { value: platform })
  const dependencies = { electron, './os-info': { deviceName: () => 'test-host', osName: () => ({ darwin: 'macos', win32: 'windows', linux: 'linux' })[platform], osVersion: () => '6.0.0' }, './prefs': { readPrefs: () => ({}) }, 'node:child_process': childProcess, './accounts': accounts, './runtime-bin': { runtimeBin, engineBin: () => '/bin/ohmyagent' }, './runtime-env': loadModule(join(desktop, 'runtime-env.ts')), './server-addresses': { resolutionEnv: async () => ({}) }, './browser/setup': { activateBrowserRuntime, closeBrowserRuntime() {}, browserService: () => null, setBrowserCapabilityListener() {} }, './browser/capability': { browserCapability: () => ({ id: 'browser', manifest: () => null }) }, '@monkeyai/capability-kit': { CapabilityHost }, './logging': { runtimeOutputLogger: stream => ({ write(chunk) { logged.push([stream, String(chunk)]) }, flush() {} }), writeLog }, './device-windows': loadModule(join(desktop, 'device-windows.ts')), './device-connections': loadModule(join(desktop, 'device-connections.ts')), './restart-policy': loadModule(join(desktop, 'restart-policy.ts')), './ipc': loadModule(join(desktop, 'ipc.ts'), { electron }) }
  dependencies['./runtime-handshake'] = loadModule(join(desktop, 'runtime-handshake.ts'), dependencies, hostProcess)
  const runtime = loadModule(join(desktop, 'runtime.ts'), dependencies, hostProcess)
  t.after(() => { for (const child of children) child.crash(0) })
  runtime.setupRuntime({ webOrigin: 'app://monkeyai' })
  const invoke = (channel, ...args) => handlers.get(channel)({ sender: webContents, senderFrame: webContents.mainFrame }, ...args)
  const endpoint = () => invoke('runtime:endpoint')
  const beforeQuit = () => { const event = { prevented: false, preventDefault() { this.prevented = true } }; appEvents.get('before-quit')(event); return event }
  return { runtime, children, endpoint, invoke, logged, capability, quits, beforeQuit, dropped, electron, hostProcess, beforeAccountUpdate: id => beforeAccountUpdate(id), setLegacy: value => { legacy = value }, logoutHook: (...args) => logoutHook(...args), account: () => account, reloadHook: (...args) => reloadHook(...args), logout: () => { account = null }, setAccount: next => { account = next }, switchAccount: next => { account = next; accountChanged() }, webContents }
}

export function updaterFixture(t, f) {
  const lifecycle = new EventEmitter(), launches = []
  const { electron, hostProcess } = f
  let exited = false
  electron.autoUpdater = new EventEmitter()
  electron.Notification = { isSupported: () => false }
  electron.app.isPackaged = true
  electron.app.once = lifecycle.once.bind(lifecycle)
  electron.app.quit = () => {
    if (exited || f.beforeQuit().prevented) return
    lifecycle.emit('will-quit')
    exited = true
    lifecycle.emit('quit', {}, 0)
  }
  Object.defineProperties(hostProcess, { env: { value: {} }, resourcesPath: { value: '/test-resources' } })
  const { NsisUpdater } = require('electron-updater/out/NsisUpdater')
  const { BaseUpdater } = loadModule(require.resolve('electron-updater/out/BaseUpdater'), {
    electron, './AppUpdater': require('electron-updater/out/AppUpdater'),
  })
  const updater = new NsisUpdater(undefined, {
    version: '26.1012.3', isPackaged: true,
    quit: () => electron.app.quit(),
    onQuit: handler => lifecycle.once('quit', (_, code) => handler(code)),
  })
  updater.logger = null
  updater.quitAndInstall = BaseUpdater.prototype.quitAndInstall.bind(updater)
  const release = { version: '26.1013.1' }
  updater.checkForUpdates = async () => { updater.emit('update-available', release); return { updateInfo: release } }
  updater.downloadUpdate = async () => {
    updater.downloadedUpdateHelper = { file: '/test-cache/update.exe', downloadedFileInfo: { isAdminRightsRequired: false } }
    updater.emit('update-downloaded', release)
    updater.addQuitHandler()
    return []
  }
  updater.restoreDownloadedUpdate = async () => {}
  updater.spawnLog = async (file, args) => {
    launches.push({ file, args, runtimeExitCode: f.children[0]?.exitCode })
    return true
  }
  const host = loadModule(join(desktop, 'updater.ts'), {
    './window-visibility': loadModule(join(desktop, 'window-visibility.ts')),
    electron, 'electron-updater': { autoUpdater: updater },
    './windows-updater': { WindowsUpdater: class { constructor() { return updater } } },
    './mac-updater': {},
    './locale': loadModule(join(desktop, 'locale.ts')),
    './update-copy': loadModule(join(desktop, 'update-copy.ts')),
    'node:fs': { existsSync: file => file.endsWith('app-update.yml'), readFileSync: () => 'provider: generic\nurl: https://updates.example.test/win/x64\n' },
    './prefs': { readPrefs: () => ({}), writePrefsPatch() {} },
    './ipc': loadModule(join(desktop, 'ipc.ts'), { electron }),
    './update-controller': loadModule(join(desktop, 'update-controller.ts')),
  }, hostProcess).setupUpdater()
  t.after(() => lifecycle.emit('will-quit'))
  return { host, launches, quit: () => electron.app.quit(), exited: () => exited }
}
