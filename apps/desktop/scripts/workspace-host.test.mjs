/**
 * [INPUT]: 依赖工作区宿主与原生视图替身。
 * [OUTPUT]: 验证页面重载、关窗与账号移除时的资源释放。
 * [POS]: 宿主与界面边界的行为回归；依赖由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 窗口主页面整页重新加载后，新页面不认识之前显示的原生视图：浏览器视图藏起来，预览视图释放，终端按会话保留。

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : createRequire(path)(id), module.exports, module)
  return module.exports
}

const bridge = loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/index.ts', import.meta.url)), {
  './browser-url.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/browser-url.ts', import.meta.url))), './hotkeys.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/hotkeys.ts', import.meta.url))),
})

function fixture() {
  const calls = []
  const record = name => (...args) => { calls.push([name, ...args]) }
  class BrowserHost { hideAll = record('browser.hideAll'); release = record('browser.release'); retainAccount() {}; has() { return false }; removeAccount = record('browser.removeAccount') }
  class TerminalHost { release = record('terminal.release'); retainAccount() {} }
  class HtmlPreviewHost { release = record('previews.release'); retainAccount() {}; removeAccount = record('previews.removeAccount') }
  class OfficePreviewHost { release = record('office.release'); retainAccount() {}; removeAccount = record('office.removeAccount') }
  let removal = async () => {}
  const module = loadModule(join(desktop, 'workspace-host.ts'), {
    electron: { app: { on() {}, getVersion: () => '0.0.0-test' }, ipcMain: { on() {}, removeAllListeners() {} }, BrowserWindow: { fromWebContents: () => null } },
    '@monkeyai/host-bridge': bridge,
    './accounts': { addAccountChangeListener() {}, currentAccount: () => null, isLoggedIn: () => false, profileDir: () => '', setBeforeAccountRemoval(fn) { removal = fn } },
    './browser-host': { BrowserHost },
    './terminal-host': { TerminalHost },
    './html-preview-host': { HtmlPreviewHost },
    './office-preview-host': { OfficePreviewHost },
    './office-preview-cache': { startCacheSweep() {} },
    './ipc': { handle() {}, integer: () => 0, record: () => ({}), text: () => '', trustedWindow: () => null },
    './runtime': { setSessionDeletedListener() {}, runtimeRequest: async () => ({ cwd: '' }), addCapabilityProvider() {} },
    './capabilities/render': { renderCapability: () => ({ id: 'render', manifest: () => null, start: async () => {}, close: async () => {} }) },
    './browser/setup': { removeBrowserAccount: record('removeBrowserAccount') },
    './browser/research': { bindEmbeddedBrowser() {} },
    './preview-page-turn': loadModule(join(desktop, 'preview-page-turn.ts')),
    './pptx-export': { exportSlideDeck: async () => ({}) },
  })
  const windowListeners = {}, contentsListeners = {}
  const window = { id: 7, on: (event, listener) => { windowListeners[event] = listener }, webContents: { on: (event, listener) => { contentsListeners[event] = listener }, send: record('owner.send') } }
  module.setupWorkspaceHost().attach(window)
  return { calls, window, windowListeners, contentsListeners, removal: (...args) => removal(...args) }
}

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
  ], 'terminals stay attached to their sessions')
})

test('closing the window still releases everything it owned', () => {
  const f = fixture()
  f.windowListeners.closed()
  assert.deepEqual(f.calls, [
    ['browser.release', undefined, undefined, 7],
    ['terminal.release', undefined, undefined, 7],
    ['previews.release', undefined, undefined, 7],
    ['office.release', undefined, undefined, 7],
  ])
})

// 移除账号默认保留本机数据：只收掉原生视图和终端；勾选删数据时才清内嵌浏览器、预览分区的存储和浏览器控制目录。
test('removing an account releases its views and terminals, and only wipes browser data when the local data goes too', async () => {
  const f = fixture()
  await f.removal('acct', false)
  assert.deepEqual(f.calls, [
    ['removeBrowserAccount', 'acct', false],
    ['terminal.release', 'acct'],
    ['previews.release', 'acct'],
    ['office.release', 'acct'],
    ['browser.release', 'acct'],
  ])
  f.calls.length = 0
  await f.removal('acct', true)
  assert.deepEqual(f.calls, [
    ['removeBrowserAccount', 'acct', true],
    ['terminal.release', 'acct'],
    ['previews.removeAccount', 'acct'],
    ['office.removeAccount', 'acct'],
    ['browser.removeAccount', 'acct'],
  ])
})
