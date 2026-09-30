import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 内置浏览器视图按窗口、账号、会话保存；窗口主页面重新加载后要能整体藏起来，再打开时接着用同一个页面。

const require = createRequire(import.meta.url)
const ts = require('typescript')
// 快捷键转发在 hotkeys.test.mjs 里单测，这里只要一个不转发的替身
const hotkeys = { forwardHotkey: () => false }
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}

const bridge = loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/index.ts', import.meta.url)), {
  './browser-url.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/browser-url.ts', import.meta.url))), './hotkeys.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/hotkeys.ts', import.meta.url))),
})

function fixture() {
  const views = []
  class WebContentsView {
    constructor(options) {
      this.options = options
      this.visible = null
      this.bounds = null
      this.destroyed = false
      views.push(this)
      const view = this
      this.webContents = {
        isDestroyed: () => view.destroyed,
        setWindowOpenHandler() {},
        on() {},
        loadURL: async () => {},
        focus() {},
        close: () => { view.destroyed = true },
        capturePage: async () => ({ isEmpty: () => false, toJPEG: () => Buffer.from('jpeg') }),
      }
    }
    setVisible(value) { this.visible = value }
    setBounds(value) { this.bounds = value }
    setBorderRadius(value) { this.radius = value }
  }
  const session = { fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {}, clearStorageData: async () => {}, clearCache: async () => {}, closeAllConnections: async () => {} }) }
  // 下载处理依赖偏好里的语言，这里不涉及，给最小替身
  const module = loadModule(join(desktop, 'browser-host.ts'), { electron: { WebContentsView, session }, '@monkeyai/host-bridge': bridge, './hotkeys': hotkeys, './preview-page-turn': loadModule(join(desktop, 'preview-page-turn.ts')), './chrome-login': loadModule(join(desktop, 'chrome-login.ts')), './prefs': { readPrefs: () => ({}) }, './locale': loadModule(join(desktop, 'locale.ts')) })
  const owner = id => ({ id, contentView: { addChildView() {}, removeChildView() {} }, isDestroyed: () => false, webContents: { getZoomFactor: () => 1, send() {}, focus() {} }, getContentSize: () => [1200, 800] })
  return { host: new module.BrowserHost(), views, owner }
}
const bounds = { x: 600, y: 0, width: 600, height: 800 }

test('reloading a window hides every browser page it owns and keeps them for the next open', () => {
  const f = fixture()
  const first = f.owner(1), second = f.owner(2)
  const a = { accountId: 'account-a', sessionId: 'session-a' }, b = { accountId: 'account-a', sessionId: 'session-b' }
  f.host.navigate(first, a, 'http://localhost:3000/')
  f.host.show(first, a, bounds)
  f.host.navigate(second, b, 'http://localhost:3000/')
  f.host.show(second, b, bounds)
  assert.deepEqual(f.views.map(view => view.visible), [true, true])

  f.host.hideAll(first.id)
  assert.deepEqual(f.views.map(view => view.visible), [false, true], 'only the reloaded window is affected')

  const state = f.host.show(first, a, bounds)
  assert.equal(state.url, 'http://localhost:3000/', 'the page itself survives the reload')
  assert.equal(f.views[0].visible, true)
  assert.equal(f.views.length, 2, 'reopening reuses the existing view')
})

test('a new design tab keeps the current page and only shows the selected tab', () => {
  const f = fixture()
  const owner = f.owner(1)
  const scope = { accountId: 'account-a', sessionId: 'session-a' }
  f.host.navigate(owner, scope, 'http://localhost:3000/current')
  f.host.navigate(owner, { ...scope, tabId: 'tab-next' }, 'http://localhost:3000/next')
  f.host.show(owner, { ...scope, tabId: 'tab-next' }, bounds)
  assert.equal(f.views.length, 2)
  assert.equal(f.views[0].visible, false)
  assert.equal(f.views[1].visible, true)
  assert.equal(f.host.show(owner, scope, bounds).url, 'http://localhost:3000/current')
  assert.equal(f.views[0].visible, true)
  assert.equal(f.views[1].visible, false)
  f.host.close(owner, { ...scope, tabId: 'tab-next' })
  assert.equal(f.views[1].destroyed, true)
  assert.equal(f.host.has(owner, { ...scope, tabId: 'tab-next' }), false)
  assert.equal(f.host.has(owner, scope), true)
})
