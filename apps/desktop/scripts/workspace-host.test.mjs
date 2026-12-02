/**
 * [INPUT]: 依赖工作区宿主、共享原生窗口工厂与标题栏高度常量、原生视图替身与禁止意外保存文件的边界替身。
 * [OUTPUT]: 验证窗口位置、全屏关闭与托盘隐藏顺序，以及远程和本机页面的资源释放。
 * [POS]: 宿主与界面边界的行为回归；依赖由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 窗口主页面整页重新加载后，新页面不认识之前显示的原生视图：浏览器视图藏起来，预览视图释放，终端按会话保留。

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))

function loadModule(path, dependencies = {}, hostProcess = process) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', 'process', code)(id => id in dependencies ? dependencies[id] : createRequire(path)(id), module.exports, module, hostProcess)
  return module.exports
}

function loadAppWindow(dependencies, platform = process.platform) {
  const visibility = loadModule(join(desktop, 'window-visibility.ts'), {}, { platform })
  const { createAppWindow } = loadModule(join(desktop, 'app-window.ts'), {
    './window-visibility': visibility,
    electron: { BrowserWindow: dependencies.BrowserWindow, screen: dependencies.screen, nativeTheme: new EventEmitter() },
    '../platform': { desktopPlatform: () => ({}) },
    './paths': { resourcesDir: '/resources' },
    './prefs': { readPrefs: dependencies.readPrefs, onPrefsChanged: () => () => {} },
    './titlebar-colors': { titleBarOverlayColors: () => ({}) },
    './updater': { sessionEnding() {} }, './logging': { writeLog() {} },
  }, { platform })
  return { createAppWindow, showAppWindow: visibility.showAppWindow }
}

function loadWindowFactory(dependencies, initialMainWindow = null) {
  const { createAppWindow } = loadAppWindow(dependencies)
  const bindings = { DESKTOP_TITLEBAR_HEIGHT: bridge.DESKTOP_TITLEBAR_HEIGHT, createAppWindow, ...dependencies }
  const file = join(desktop, 'index.ts')
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const factory = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createWindow')
  assert.ok(factory)
  const code = ts.transpileModule(factory.getText(source), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  return new Function('initialMainWindow', ...Object.keys(bindings), 'let mainWindow = initialMainWindow;\n' + code + '\nreturn createWindow;')(initialMainWindow, ...Object.values(bindings))
}

const bridge = loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/index.ts', import.meta.url)), {
  './browser-url.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/browser-url.ts', import.meta.url))), './hotkeys.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/hotkeys.ts', import.meta.url))),
})

function fixture(remote = false, attach = true) {
  const calls = []
  const handlers = new Map()
  const target = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', transport: 'relay', name: 'Win' }
  const record = name => (...args) => { calls.push([name, ...args]) }
  class BrowserHost { hideAll = record('browser.hideAll'); release = record('browser.release'); retainAccount() {}; has() { return false }; removeAccount = record('browser.removeAccount') }
  class HtmlPreviewHost { release = record('previews.release'); retainAccount() {}; removeAccount = record('previews.removeAccount'); create = async (...args) => { record('previews.create')(...args); return 'monkeyai-preview://fixture/page.html' }; revoke = record('previews.revoke') }
  class OfficePreviewHost { release = record('office.release'); retainAccount() {}; removeAccount = record('office.removeAccount'); create = async (...args) => { record('office.create')(...args); return { id: 'office', url: 'http://127.0.0.1/office' } }; revoke = record('office.revoke') }
  let removal = async () => {}
  const module = loadModule(join(desktop, 'workspace-host.ts'), {
    electron: { app: { on() {}, getVersion: () => '0.0.0-test' }, ipcMain: { on() {}, removeAllListeners() {} }, BrowserWindow: { fromWebContents: () => null } },
    '@monkeyai/host-bridge': bridge,
    './fonts': { listSystemFonts: async () => [] },
    './accounts': { addAccountChangeListener() {}, currentAccount: () => remote ? { id: 'acct' } : null, isLoggedIn: () => remote, profileDir: () => '', setBeforeAccountRemoval(fn) { removal = fn } },
    './browser-host': { BrowserHost },
    './browser/annotations': { BrowserAnnotationFiles: class {} },
    './browser/workspace-state': loadModule(join(desktop, 'browser/workspace-state.ts'), { '@monkeyai/host-bridge': bridge }),
    './html-preview-host': { HtmlPreviewHost },
    './html-preview': loadModule(join(desktop, 'html-preview.ts')),
    './browser/import-dialog': { browserFileAction: () => assert.fail('工作区生命周期测试不应导入浏览器数据') },
    './office-preview-host': { OfficePreviewHost },
    './office-preview-cache': { startCacheSweep() {} },
    './files': { remoteHtmlResources: () => async () => new Response('asset'), remoteOfficeSource: async () => ({ size: 10, fingerprint: 'test', download: async () => {}, assertCurrent() {} }) },
    './ipc': { handle(name, validate, run) { handlers.set(name, (event, ...args) => run(event, ...validate(args))) }, integer: value => value, record: value => value, text: value => value, trustedWorkspace: () => window, workspaceOwner: () => window },
    './runtime': { setSessionDeletedListener() {}, runtimeRequest: async () => { calls.push(['runtimeRequest']); return { cwd: '' } }, addCapabilityProvider() {}, runtimeTarget: () => remote ? target : null, captureRemoteRuntime: () => ({ target, assertCurrent() {} }) },
    './capabilities/render': { renderCapability: () => ({ id: 'render', manifest: () => null, start: async () => {}, close: async () => {} }) },
    './browser/setup': { removeBrowserAccount: record('removeBrowserAccount') },
    './browser/research': { bindEmbeddedBrowser() {} },
    './preview-page-turn': loadModule(join(desktop, 'preview-page-turn.ts')),
    './pptx-export': { exportSlideDeck: async () => ({}) },
    './file-save': { saveSlideDeck: () => assert.fail('workspace lifecycle tests must not open a save dialog') },
    './device-session': { clearDeviceSessions: record('clearDeviceSessions') },
  })
  const windowListeners = {}, contentsListeners = {}
  const window = { id: 7, on: (event, listener) => { windowListeners[event] = listener }, webContents: { on: (event, listener) => { contentsListeners[event] = listener }, send: record('owner.send') } }
  const api = module.setupWorkspaceHost()
  if (attach) api.attach(window)
  return { api, calls, window, windowListeners, contentsListeners, target, invoke: (name, ...args) => handlers.get(name)({ sender: window.webContents }, ...args), removal: (...args) => removal(...args) }
}

test('remote HTML binds the trusted device and never resolves its path on the controller', async () => {
  const f = fixture(true)
  const result = await f.invoke('workspace:html-preview:create', { accountId: 'acct', sessionId: 'remote-session', device: { machineId: 'forged' } }, 'C:/win-workspace/page.html', '<p>remote</p>')
  assert.equal(result, 'monkeyai-preview://fixture/page.html')
  assert.equal(f.calls.some(call => call[0] === 'runtimeRequest'), false)
  const created = f.calls.find(call => call[0] === 'previews.create')
  assert.deepEqual(created[2], { accountId: 'acct', sessionId: 'remote-session', device: { serverId: f.target.serverId, userId: f.target.userId, machineId: f.target.machineId } })
})

test('remote Office uses its verified source and rejects a link for another session before local lookup', async () => {
  const f = fixture(true)
  const fileRef = { serverId: f.target.serverId, userId: f.target.userId, machineId: f.target.machineId, sessionId: 'remote-session', path: 'report.docx' }
  const scope = { accountId: 'acct', sessionId: 'remote-session' }
  const result = await f.invoke('workspace:office-preview:create', scope, 'report.docx', { fileRef })
  assert.equal(result.id, 'office')
  const created = f.calls.find(call => call[0] === 'office.create')
  assert.deepEqual(created[2].device, { serverId: f.target.serverId, userId: f.target.userId, machineId: f.target.machineId })
  assert.equal(created[4].fingerprint, 'test')
  assert.equal(f.calls.some(call => call[0] === 'runtimeRequest'), false)
  await assert.rejects(f.invoke('workspace:office-preview:create', scope, 'report.docx', { fileRef: { ...fileRef, sessionId: 'other' } }), /invalid_file_link/)
})

test('the main page forwards preview keys when focus leaves the native view', () => {
  const f = fixture()
  f.contentsListeners['before-input-event']({}, { type: 'keyDown', key: 'ArrowRight' })
  assert.deepEqual(f.calls, [['owner.send', 'workspace:html-preview:turn', 1]])
})

test('a main-frame navigation such as reload hides the browser pages and drops the previews of that window only', () => {
  const f = fixture()
  f.contentsListeners['did-navigate']()
  assert.deepEqual(f.calls, [
    ['browser.hideAll', 7],
    ['previews.release', undefined, undefined, 7],
    ['office.release', undefined, undefined, 7],
  ])
})

test('closing the window still releases everything it owned', () => {
  const f = fixture()
  f.windowListeners.closed()
  assert.deepEqual(f.calls, [
    ['browser.release', undefined, undefined, 7],
    ['previews.release', undefined, undefined, 7],
    ['office.release', undefined, undefined, 7],
  ])
})

// 移除账号默认保留本机数据：只收掉原生视图；勾选删数据时才清内嵌浏览器、预览分区的存储和浏览器控制目录。
test('removing an account releases its views, and only wipes browser data when the local data goes too', async () => {
  const f = fixture()
  await f.removal('acct', false)
  assert.deepEqual(f.calls, [
    ['removeBrowserAccount', 'acct', false],
    ['previews.release', 'acct'],
    ['office.release', 'acct'],
    ['browser.release', 'acct'],
  ])
  f.calls.length = 0
  await f.removal('acct', true)
  assert.deepEqual(f.calls, [
    ['removeBrowserAccount', 'acct', true],
    ['previews.removeAccount', 'acct'],
    ['office.removeAccount', 'acct'],
    ['browser.removeAccount', 'acct'],
    ['clearDeviceSessions', 'acct'],
  ])
})


test('the actual remote window factory wires preview cleanup on reload and close', async () => {
  const f = fixture(true, false)
  const events = new EventEmitter(), contents = new EventEmitter()
  f.window.on = events.on.bind(events)
  Object.assign(f.window.webContents, { on: contents.on.bind(contents), once: contents.once.bind(contents), loadURL: async () => {}, setWindowOpenHandler() {} })
  Object.assign(f.window, { loadURL: async () => {}, setMenuBarVisibility() {} })
  const dependencies = {
    currentAccount: () => ({ id: 'acct', server: { url: 'https://server.test' } }),
    ErrorCode: {}, screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1400, height: 900 } }) },
    BrowserWindow: class { static getFocusedWindow() { return null }; constructor() { return f.window } },
    productName: () => 'MonkeyAI', resolveLocale: () => 'en', readPrefs: () => ({}), app: { getLocale: () => 'en' },
    DeviceWorkbench: class { constructor() { return Object.assign(f.window, { setVisible() {} }) } },
    workbenches: { activate() {} }, configureWorkbench() {},
    join, resourcesDir: '/resources',
    THEMED_TITLE_BAR: false, titleBarColors: () => ({}), deviceSession: () => ({}), webDir: '/web', webDevUrl: undefined,
    __dirname: desktop, workspaceHost: f.api, nativeTheme: {}, quitting: false,
    shell: { openExternal: async () => {} }, isTrustedNavigation: () => true, preventPreviewNavigation() {}, watchRenderer() {},
    payloadRecovery: { loading() {} }, WEB_URL: 'app://monkeyai/',
  }
  const createWindow = loadWindowFactory(dependencies)
  createWindow(f.target)
  const scope = { accountId: 'acct', sessionId: 'remote-session' }
  const fileRef = { ...f.target, sessionId: scope.sessionId, path: 'report.docx' }
  await f.invoke('workspace:html-preview:create', scope, 'page.html', '<p>remote</p>')
  await f.invoke('workspace:office-preview:create', scope, fileRef.path, { fileRef })
  f.calls.length = 0
  contents.emit('did-navigate')
  assert.deepEqual(f.calls.filter(call => /^(previews|office)\.release$/.test(call[0])), [
    ['previews.release', undefined, undefined, f.window.id], ['office.release', undefined, undefined, f.window.id],
  ])
  f.calls.length = 0
  events.emit('closed')
  assert.deepEqual(f.calls.filter(call => /^(previews|office)\.release$/.test(call[0])), [
    ['previews.release', undefined, undefined, f.window.id], ['office.release', undefined, undefined, f.window.id],
  ])
})

function trayWindow(platform = 'darwin', auxiliary = false) {
  class Window extends EventEmitter {
    fullscreen = true
    actions = []
    isFullScreen() { return this.fullscreen }
    isDestroyed() { return false }
    setFullScreen(value) { this.fullscreen = value; this.actions.push(['fullscreen', value]) }
    hide() { this.actions.push(['hide']) }
    setMenuBarVisibility() {}
    show() { this.actions.push(['show']) }
    requestClose() {
      let prevented = false
      this.emit('close', { preventDefault() { prevented = true } })
      return prevented
    }
  }
  const { createAppWindow, showAppWindow } = loadAppWindow({
    BrowserWindow: Window, readPrefs: () => ({}), screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) },
  }, platform)
  let quitting = false
  const win = createAppWindow({ title: 'MonkeyAI', auxiliary, quitting: () => quitting })
  return { win, show: () => showAppWindow(win), quit: () => { quitting = true } }
}

test('closing a fullscreen main window twice waits for one macOS Space exit before hiding', () => {
  const { win } = trayWindow()
  assert.equal(win.requestClose(), true)
  assert.equal(win.requestClose(), true)
  assert.deepEqual(win.actions, [['fullscreen', false]])
  win.emit('leave-full-screen')
  assert.deepEqual(win.actions, [['fullscreen', false], ['hide']])

  win.actions.length = 0
  assert.equal(win.requestClose(), true)
  assert.deepEqual(win.actions, [['hide']])
})

test('closing during a manual fullscreen exit waits even after macOS clears its fullscreen flag', () => {
  const { win } = trayWindow()
  win.emit('enter-full-screen')
  win.fullscreen = false
  assert.equal(win.requestClose(), true)
  assert.deepEqual(win.actions, [])
  win.emit('leave-full-screen')
  assert.deepEqual(win.actions, [['hide']])
})

test('reopening during the fullscreen exit cancels the pending hide', () => {
  const { win, show } = trayWindow()
  assert.equal(win.requestClose(), true)
  show()
  win.emit('leave-full-screen')
  assert.deepEqual(win.actions, [['fullscreen', false], ['show']])
})

test('quitting during the fullscreen exit allows native close', () => {
  const { win, quit } = trayWindow()
  assert.equal(win.requestClose(), true)
  quit()
  assert.equal(win.requestClose(), false)
  win.emit('leave-full-screen')
  assert.deepEqual(win.actions, [['fullscreen', false]])
})

test('auxiliary windows close normally and Windows and Linux main windows hide immediately', () => {
  const auxiliary = trayWindow('darwin', true).win
  assert.equal(auxiliary.requestClose(), false)
  assert.deepEqual(auxiliary.actions, [])
  for (const platform of ['linux', 'win32']) {
    const { win } = trayWindow(platform)
    win.emit('enter-full-screen')
    assert.equal(win.requestClose(), true)
    win.emit('leave-full-screen')
    assert.deepEqual(win.actions, [['hide']])
  }
})

test('device windows use the available offset on their source display without moving the original window', async t => {
  const primary = { x: 0, y: 24, width: 2560, height: 1416 }
  const cases = [
    { name: 'main window stays centered', area: primary, local: true, expected: { x: 560, y: 282, width: 1440, height: 900 } },
    { name: 'normal offset', area: primary, reference: { x: 560, y: 282, width: 1440, height: 900 }, expected: { x: 592, y: 314, width: 1440, height: 900 } },
    { name: 'right and bottom edges', area: primary, reference: { x: 1120, y: 540, width: 1440, height: 900 }, expected: { x: 1088, y: 508, width: 1440, height: 900 } },
    { name: 'secondary display left of primary', area: { x: -1920, y: 0, width: 1920, height: 1080 }, reference: { x: -1720, y: 80, width: 1440, height: 900 }, expected: { x: -1688, y: 112, width: 1440, height: 900 } },
    { name: 'secondary display above primary', area: { x: 0, y: -1200, width: 1920, height: 1200 }, reference: { x: 240, y: -1100, width: 1440, height: 900 }, expected: { x: 272, y: -1068, width: 1440, height: 900 } },
    { name: 'space reserved on small display', area: { x: 0, y: 0, width: 1366, height: 768 }, reference: { x: 0, y: 0, width: 1366, height: 768 }, expected: { x: 32, y: 32, width: 1334, height: 736 } },
    { name: 'less than a full offset remains usable', area: { x: 0, y: 0, width: 980, height: 620 }, reference: { x: 0, y: 0, width: 980, height: 620 }, expected: { x: 20, y: 20, width: 960, height: 600 } },
    { name: 'no spare space preserves visibility', area: { x: 0, y: 0, width: 800, height: 550 }, reference: { x: 0, y: 0, width: 800, height: 550 }, expected: { x: 0, y: 0, width: 800, height: 550 } },
    { name: 'unfocused app uses its main window', area: primary, fallback: true, reference: { x: 560, y: 282, width: 1440, height: 900 }, expected: { x: 592, y: 314, width: 1440, height: 900 } },
  ]
  for (const scenario of cases) await t.test(scenario.name, () => {
    const original = scenario.reference ? { ...scenario.reference } : null
    const reference = original ? { isDestroyed: () => false, getBounds: () => original } : null
    let matched = false
    class Window extends EventEmitter {
      static getFocusedWindow() { return scenario.fallback ? null : reference }
      constructor(options) { super(); this.options = options }
      setMenuBarVisibility() {}
    }
    const createWindow = loadWindowFactory({
      BrowserWindow: Window, currentAccount: () => ({ id: 'acct' }),
      screen: {
        getPrimaryDisplay: () => ({ workArea: primary }),
        getDisplayMatching: bounds => { assert.equal(bounds, original); matched = true; return { workArea: scenario.area } },
      },
      THEMED_TITLE_BAR: false, productName: () => 'MonkeyAI', resolveLocale: () => 'en', readPrefs: () => ({}), app: { getLocale: () => 'en' },
      join, resourcesDir: '/resources',
    }, scenario.fallback ? reference : null)
    const { x, y, width, height, minWidth, minHeight } = createWindow(scenario.local ? undefined : { name: 'Win' }, true).options
    assert.deepEqual({ x, y, width, height }, scenario.expected)
    assert.ok(width >= minWidth && height >= minHeight)
    assert.ok(x >= scenario.area.x && y >= scenario.area.y && x + width <= scenario.area.x + scenario.area.width && y + height <= scenario.area.y + scenario.area.height)
    assert.equal(matched, Boolean(scenario.reference))
    assert.deepEqual(original, scenario.reference ?? null)
  })
})
