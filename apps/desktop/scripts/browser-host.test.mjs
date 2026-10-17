/**
 * [INPUT]: 依赖内置浏览器宿主和窗口替身。
 * [OUTPUT]: 验证页面键盘、焦点隔离、重载与设计页签生命周期。
 * [POS]: 宿主与界面边界的行为回归；依赖由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { modernPlatformFixture } from './modern-platform-fixture.mjs'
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
// DPAPI 解密在 Windows 上才会走到，替身挡住：进程边界由 dpapi.test.mjs 单独验证
const dpapi = { decryptDpapi: () => Promise.reject(new Error('DPAPI 解密不在这个测试里')) }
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
  const views = []
  class WebContentsView {
    constructor(options) {
      this.options = options
      this.visible = null
      this.bounds = null
      this.destroyed = false
      this.listeners = {}
      this.visibility = []
      views.push(this)
      const view = this
      this.webContents = {
        isDestroyed: () => view.destroyed,
        setWindowOpenHandler() {},
        on: (name, listener) => { view.listeners[name] = listener },
        // 挂在窗口上的视图加载页面时，Chromium 会把窗口内部的键盘输入交给它，窗口本身不失焦；
        // 未挂载的视图不参与窗口的输入分配，所以按 owner 是否设置来区分。
        loadURL: async url => {
          view.url = url
          if (view.owner?.webContents.focused) {
            view.focused = true
            view.owner.webContents.focused = false
          }
        },
        getURL: () => view.url ?? 'about:blank',
        isFocused: () => view.focused === true,
        focus: () => {
          view.focused = true
          if (view.owner) view.owner.webContents.focused = false
        },
        close: () => { view.destroyed = true },
        capturePage: async () => ({ isEmpty: () => false, toJPEG: () => Buffer.from('jpeg') }),
      }
    }
    setVisible(value) {
      this.visibility.push(value)
      this.visible = value
      // macOS 原生视图首次展示可能同步扰动窗口内部焦点。
      if (value && this.owner?.webContents.focused) {
        this.focused = true
        this.owner.webContents.focused = false
      }
    }
    setBounds(value) { this.bounds = value }
    setBorderRadius(value) { this.radius = value }
  }
  const session = { fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {}, clearStorageData: async () => {}, clearCache: async () => {}, closeAllConnections: async () => {} }) }
  // 下载处理依赖偏好里的语言，这里不涉及，给最小替身
  const platform = modernPlatformFixture({ WebContentsView, session })
  const module = loadModule(join(desktop, 'browser-host.ts'), { '../platform': platform, electron: { WebContentsView, session }, '@monkeyai/host-bridge': bridge, './hotkeys': hotkeys, './preview-page-turn': loadModule(join(desktop, 'preview-page-turn.ts')), './chrome-login': loadModule(join(desktop, 'chrome-login.ts')), './dpapi': dpapi, './prefs': { readPrefs: () => ({}) }, './locale': loadModule(join(desktop, 'locale.ts')) })
  const owner = id => {
    const sent = [], listeners = {}
    const webContents = {
      focused: true,
      getZoomFactor: () => 1,
      send: (...args) => sent.push(args),
      isFocused() { return this.focused },
      focus() {
        if (window.focused) {
          this.focused = true
          for (const view of views) if (view.owner === window) view.focused = false
        }
        window.focusCalls++
      },
    }
    const window = {
      id, sent, focused: true, focusCalls: 0, webContents,
      contentView: { addChildView(view) { view.owner = window }, removeChildView(view) { if (view.owner === window) view.owner = undefined } },
      isDestroyed: () => false,
      isFocused() { return this.focused },
      on(name, listener) { (listeners[name] ??= []).push(listener) },
      setFocused(value) {
        this.focused = value
        if (!value) this.webContents.focused = false
        else this.webContents.focused = true
        for (const listener of listeners[value ? 'focus' : 'blur'] ?? []) listener()
      },
      getContentSize: () => [1200, 800],
    }
    return platform.registerWindow(window)
  }
  return { host: new module.BrowserHost(), views, owner }
}
const bounds = { x: 600, y: 0, width: 600, height: 800 }

test('browser keys stay in the page except at the explicitly selected slide URL', async () => {
  const f = fixture(), owner = f.owner(1)
  const scope = { accountId: 'account-a', sessionId: 'session-a' }
  const slide = 'http://localhost:3000/slide'
  await f.host.navigate(owner, scope, slide)
  f.host.show(owner, scope, bounds)
  const input = key => {
    let prevented = false
    f.views[0].listeners['before-input-event']({ preventDefault: () => { prevented = true } }, { type: 'keyDown', key })
    return prevented
  }
  for (const key of ['ArrowLeft', 'ArrowRight', ' ', 'Enter', 'w']) assert.equal(input(key), false)
  assert.deepEqual(owner.sent, [])
  f.host.show(owner, scope, bounds, slide)
  assert.equal(input('ArrowRight'), false, 'forwarding a turn must preserve the Chromium key cycle')
  assert.deepEqual(owner.sent.at(-1), ['workspace:html-preview:turn', 1])
  assert.equal(input(' '), false)
  await f.host.navigate(owner, scope, 'https://example.com/search')
  assert.equal(input(' '), false, 'research pages keep their keyboard input in a deck session')
  await f.host.navigate(owner, scope, slide)
  assert.equal(input('ArrowLeft'), false)
  assert.deepEqual(owner.sent.at(-1), ['workspace:html-preview:turn', -1])
  f.host.show(owner, scope, bounds)
  assert.equal(input('ArrowLeft'), false, 'showing an ordinary browser resets slide input')
})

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

test('a visible browser stays rendered without repeated visibility calls stealing focus', async () => {
  const settle = () => new Promise(resolve => setImmediate(resolve))
  const f = fixture(), owner = f.owner(1)
  const scope = { accountId: 'account-a', sessionId: 'session-a' }
  f.host.navigate(owner, scope, 'https://example.com/research')
  // 加载会把焦点交给原生视图，交还是跟着加载完成走的，先让它落定。
  await settle()
  f.host.show(owner, scope, bounds)
  assert.equal(f.views[0].visible, true)
  assert.equal(owner.webContents.isFocused(), true, 'first display returns focus disturbed by the native view')
  const visibilityCalls = f.views[0].visibility.length

  owner.setFocused(false)
  f.host.navigate(owner, scope, 'https://example.com/research-next')
  assert.equal(f.views[0].visible, true, 'an existing page keeps rendering instead of becoming a blank viewport')
  assert.equal(f.views[0].visibility.length, visibilityCalls, 'page events do not repeat setVisible(true) in the background')
  const focusCalls = owner.focusCalls

  owner.setFocused(true)
  assert.equal(f.views[0].visible, true)
  assert.equal(f.views[0].visibility.length, visibilityCalls, 'returning to an already visible page does not toggle its native view')
  assert.equal(owner.focusCalls, focusCalls, 'an already visible page does not disturb focus again')
})

test('a browser first requested in the background renders without activating MonkeyAI', () => {
  const f = fixture(), owner = f.owner(1)
  const scope = { accountId: 'account-a', sessionId: 'session-a' }
  owner.setFocused(false)
  f.host.navigate(owner, scope, 'https://example.com/research')
  f.host.show(owner, scope, bounds)
  assert.equal(f.views[0].visible, true, 'the native page must not become a blank viewport while the window is inactive')
  assert.equal(owner.focusCalls, 0, 'background browser execution must not activate the app')
  const visibilityCalls = f.views[0].visibility.length

  f.host.navigate(owner, scope, 'https://example.com/research-next')
  assert.equal(f.views[0].visibility.length, visibilityCalls, 'background page events do not repeat setVisible(true)')

  owner.setFocused(true)
  f.views[0].webContents.focus()
  f.host.hide(owner, scope)
  assert.equal(f.views[0].visible, false)
  assert.equal(owner.webContents.isFocused(), true, 'hiding a focused browser returns input to the host')
})

test('a background page never takes keyboard input from the window it belongs to', async () => {
  const settle = () => new Promise(resolve => setImmediate(resolve))
  const f = fixture(), owner = f.owner(1)
  // 另一个会话正在后台跑浏览器：页面属于这个窗口，但用户看不见。
  const background = { accountId: 'account-a', sessionId: 'session-b' }
  const typing = owner.focusCalls
  f.host.navigate(owner, background, 'https://example.com/search')
  await settle()
  assert.equal(f.views[0].visible, false, 'the background page stays hidden')
  assert.equal(f.views[0].owner, undefined, 'a background page is not attached to the window at all')
  assert.equal(owner.webContents.isFocused(), true, 'the background load leaves the composer input alone')
  assert.equal(f.views[0].webContents.isFocused(), false, 'the invisible page never holds the keyboard')

  // 检索和读页会连续导航：后台路径全程不该碰窗口内部的输入分配。
  f.host.navigate(owner, background, 'https://example.com/article')
  await settle()
  assert.equal(owner.webContents.isFocused(), true, 'every background navigation leaves input where it was')
  assert.equal(owner.focusCalls, typing, 'no handing back is needed because nothing was taken')

  // 用户打开面板：这时才挂到窗口上。
  f.host.show(owner, background, bounds)
  assert.equal(f.views[0].owner, owner, 'opening the panel attaches the page')
  assert.equal(f.views[0].visible, true)

  // 面板可见时加载页面会拿走输入，宿主持有输入时得交还。
  f.host.navigate(owner, background, 'https://example.com/visible')
  await settle()
  assert.equal(owner.webContents.isFocused(), true, 'a visible panel hands input back while the user types in the app')

  // 用户自己关上面板：又要摘下来，后台路径重新变得无副作用。
  f.host.hide(owner, background)
  const afterHide = owner.focusCalls
  assert.equal(f.views[0].owner, undefined, 'closing the panel detaches the page again')
  f.host.navigate(owner, background, 'https://example.com/again')
  await settle()
  assert.equal(owner.webContents.isFocused(), true, 'a detached page keeps leaving input alone')
  assert.equal(owner.focusCalls, afterHide, 'nothing is taken, so nothing needs handing back')

  // 用户正在页面里操作（面板可见）：不该把输入从页面捣回来。
  f.host.show(owner, background, bounds)
  f.views[0].webContents.focus()
  f.host.navigate(owner, background, 'https://example.com/user-typing')
  await settle()
  assert.equal(owner.webContents.isFocused(), false, 'input is left in the page when the user was working there')
})
