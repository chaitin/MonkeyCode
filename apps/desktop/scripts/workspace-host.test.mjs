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
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}

const bridge = loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/index.ts', import.meta.url)), {
  './browser-url.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/browser-url.ts', import.meta.url))), './hotkeys.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/hotkeys.ts', import.meta.url))),
})

function fixture() {
  const calls = []
  const record = name => (...args) => { calls.push([name, ...args]) }
  class BrowserHost { hideAll = record('browser.hideAll'); release = record('browser.release'); retainAccount() {}; has() { return false } }
  class TerminalHost { release = record('terminal.release'); retainAccount() {} }
  class HtmlPreviewHost { release = record('previews.release'); retainAccount() {}; async removeAccount() {} }
  const module = loadModule(join(desktop, 'workspace-host.ts'), {
    electron: { app: { on() {} } },
    '@monkeyai/host-bridge': bridge,
    './accounts': { addAccountChangeListener() {}, currentAccount: () => null, isLoggedIn: () => false, profileDir: () => '', setBeforeAccountRemoval() {} },
    './browser-host': { BrowserHost },
    './terminal-host': { TerminalHost },
    './html-preview-host': { HtmlPreviewHost },
    './ipc': { handle() {}, integer: () => 0, record: () => ({}), text: () => '', trustedWindow: () => null },
    './runtime': { setSessionDeletedListener() {} },
    './browser/setup': { removeBrowserAccount() {} },
  })
  const windowListeners = {}, contentsListeners = {}
  const window = { id: 7, on: (event, listener) => { windowListeners[event] = listener }, webContents: { on: (event, listener) => { contentsListeners[event] = listener } } }
  module.setupWorkspaceHost().attach(window)
  return { calls, windowListeners, contentsListeners }
}

test('a main-frame navigation such as reload hides the browser pages and drops the previews of that window only', () => {
  const f = fixture()
  f.contentsListeners['did-navigate']()
  assert.deepEqual(f.calls, [
    ['browser.hideAll', 7],
    ['previews.release', undefined, undefined, 7],
  ], 'terminals stay attached to their sessions')
})

test('closing the window still releases everything it owned', () => {
  const f = fixture()
  f.windowListeners.closed()
  assert.deepEqual(f.calls, [
    ['browser.release', undefined, undefined, 7],
    ['terminal.release', undefined, undefined, 7],
    ['previews.release', undefined, undefined, 7],
  ])
})
