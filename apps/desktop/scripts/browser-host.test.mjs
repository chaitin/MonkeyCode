/**
 * [INPUT]: 依赖内置浏览器宿主和窗口替身；界面缩放控制器在独立测试与真实内核烟测覆盖。
 * [OUTPUT]: 验证网页链接前后台页签、旧内核原生回退、自关闭通知及重复回收、弹窗边界、焦点隔离与持久页签恢复；验证子域读取前互斥及登录导入的文档归属。
 * [POS]: 宿主与界面边界的行为回归；依赖由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { modernPlatformFixture } from './modern-platform-fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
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

function fixture(options = {}) {
  const views = []
  const simulateDocumentCommits = Boolean(options.chromeLogin)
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
        setWindowOpenHandler(handler) { view.openWindow = handler },
        on: (name, listener) => { view.listeners[name] = listener },
        // 挂在窗口上的视图加载页面时，Chromium 会把窗口内部的键盘输入交给它，窗口本身不失焦；
        // 未挂载的视图不参与窗口的输入分配，所以按 owner 是否设置来区分。
        loadURL: async (url, options) => {
          view.url = url
          view.loadOptions = options
          if (simulateDocumentCommits) view.listeners['did-navigate']?.()
          if (view.owner?.webContents.focused) {
            view.focused = true
            view.owner.webContents.focused = false
          }
        },
        getURL: () => view.url ?? 'about:blank',
        getTitle: () => '', isLoading: () => false,
        navigationHistory: { canGoBack: () => false, canGoForward: () => false },
        isFocused: () => view.focused === true,
        focus: () => {
          view.focused = true
          if (view.owner) view.owner.webContents.focused = false
          view.listeners.focus?.()
        },
        close: () => { view.destroyed = true; view.listeners.destroyed?.() },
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
    closeFromPage() {
      this.destroyed = true
      this.webContents = undefined
      this.listeners.destroyed?.()
    }
  }
  const session = { fromPartition: () => ({ webRequest: { onBeforeRequest() {} }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {}, clearStorageData: async () => {}, clearCache: async () => {}, closeAllConnections: async () => {} }) }
  // 下载处理依赖偏好里的语言，这里不涉及，给最小替身
  const platform = modernPlatformFixture({ WebContentsView, session })
  if (options.legacy) platform.desktopPlatform().supportsWindowOpenView = false
  const module = loadModule(join(desktop, 'browser-host.ts'), { './browser/annotation-markers': { markBrowserAnnotations() {} }, './browser/annotations': { cancelBrowserAnnotation() {} }, './browser/embedded-downloads': loadModule(join(desktop, 'browser/embedded-downloads.ts')), '../platform': platform, electron: { WebContentsView, session }, '@monkeyai/host-bridge': bridge, './hotkeys': hotkeys, './ui-scale': { followUiScale() {} }, './preview-page-turn': loadModule(join(desktop, 'preview-page-turn.ts')), './chrome-login': options.chromeLogin ?? loadModule(join(desktop, 'chrome-login.ts')), './dpapi': dpapi, './browser/permissions': { installBrowserPermissions() {}, forgetBrowserPermissions() {} }, './browser/popups': loadModule(join(desktop, 'browser/popups.ts'), { '@monkeyai/host-bridge': bridge }), './prefs': { readPrefs: () => ({}) }, './locale': loadModule(join(desktop, 'locale.ts')) })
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
  return { host: new module.BrowserHost(options), views, owner }
}
function pageDocument(owner, scope) {
  return owner.sent.filter(([event, state]) => event === 'workspace:browser:state' && state.accountId === scope.accountId && state.sessionId === scope.sessionId && state.tabId === (scope.tabId ?? 'main')).at(-1)?.[1].documentId
}
const bounds = { x: 600, y: 0, width: 600, height: 800 }

test('导入回执的刷新只命中点击时的文档，不创建或重载替换页', () => {
  const f = fixture({ chromeLogin: {} }), owner = f.owner(1), scope = { accountId: 'a', sessionId: 's' }, url = 'https://example.test/login'
  const refresh = (id, expected = url) => f.host.reloadDocument(owner, scope, expected, id)
  assert.equal(refresh('missing'), false)
  assert.equal(f.views.length, 0)
  f.host.navigate(owner, scope, url)
  let reloads = 0
  f.views[0].webContents.reload = () => { reloads++ }
  const instance = () => owner.sent.filter(([event]) => event === 'workspace:browser:state').at(-1)?.[1].tabInstanceId
  const firstInstance = instance()
  assert.ok(firstInstance)
  const old = pageDocument(owner, scope)
  f.host.navigate(owner, scope, url)
  assert.equal(instance(), firstInstance)
  assert.equal(refresh(old), false)
  const current = pageDocument(owner, scope)
  assert.equal(refresh(current, url + '/other'), false)
  assert.equal(reloads, 0)
  assert.equal(refresh(current), true)
  assert.equal(refresh(current), false)
  assert.equal(reloads, 1)
  f.host.close(owner, scope)
  assert.equal(refresh(current), false)
  assert.equal(f.views.length, 1)
  f.host.navigate(owner, scope, url)
  assert.notEqual(instance(), firstInstance, '重开的 main 不能继承原实例')
  assert.equal(refresh(current), false)
})

test('登录导入只认已打开的原网页，页面变化后不写入或刷新新页面', async () => {
  const url = 'https://example.test/login', next = 'https://example.test/other'
  let finish, reads = 0, writes = 0, reloads = 0
  const f = fixture({ chromeLogin: { readChromeCookies(_url, profileId) { assert.equal(profileId, 'chosen'); reads++; return new Promise(resolve => { finish = resolve }) } } })
  const owner = f.owner(1), scope = { accountId: 'a', sessionId: 's' }
  await assert.rejects(f.host.importChromeCookies(owner, scope, url, 'chosen', pageDocument(owner, scope)), /invalid_browser_url/)
  assert.equal(f.views.length, 0)
  f.host.navigate(owner, scope, url)
  const contents = f.views[0].webContents
  contents.session = { cookies: { set: async () => { writes++ }, flushStore: async () => {} } }
  contents.reload = () => { reloads++ }
  await assert.rejects(f.host.importChromeCookies(owner, scope, next, 'chosen', pageDocument(owner, scope)), /invalid_browser_url/)
  assert.equal(reads, 0)
  const pending = f.host.importChromeCookies(owner, scope, url, 'chosen', pageDocument(owner, scope))
  f.host.navigate(owner, scope, next)
  finish({ cookies: [{}], skipped: 0 })
  await assert.rejects(pending, /invalid_browser_url/)
  assert.equal(writes, 0)
  assert.equal(reloads, 0)
  const empty = f.host.importChromeCookies(owner, scope, next, 'chosen', pageDocument(owner, scope))
  finish({ cookies: [], skipped: 0 })
  assert.equal((await empty).imported, 0)
  assert.equal(reloads, 0)
  const ok = f.host.importChromeCookies(owner, scope, next, 'chosen', pageDocument(owner, scope))
  finish({ cookies: [{}], skipped: 0 })
  assert.equal((await ok).imported, 1)
  assert.equal(reloads, 0)
  contents.session.cookies.flushStore = async () => { f.host.navigate(owner, scope, url) }
  const changed = f.host.importChromeCookies(owner, scope, next, 'chosen', pageDocument(owner, scope))
  finish({ cookies: [{}], skipped: 0 })
  await changed
  assert.equal(reloads, 0)
})

test('并发导入隔离账号，冲突不排队、不读取第二份配置，保存完成前不放行', async () => {
  const reads = [], written = []
  const f = fixture({ chromeLogin: { async readChromeCookies(url, profile) {
    reads.push(profile)
    return { cookies: [{ domain: new URL(url).hostname.endsWith('.example.test') ? '.example.test' : undefined, value: profile }], skipped: 0 }
  } } })
  const setupPage = (windowId, accountId, hostname) => {
    const owner = f.owner(windowId), scope = { accountId, sessionId: 's' + windowId }, url = 'https://' + hostname + '/login'
    f.host.navigate(owner, scope, url)
    const contents = f.views.at(-1).webContents
    contents.session = { cookies: { set: async item => { written.push(item.value) }, flushStore: async () => {} } }
    return { store: contents.session.cookies, start: profile => f.host.importChromeCookies(owner, scope, url, profile, pageDocument(owner, scope)) }
  }
  const first = setupPage(1, 'a', 'one.example.test'), second = setupPage(2, 'a', 'one.example.test:8443'), sibling = setupPage(3, 'a', 'two.example.test')
  const unrelated = setupPage(4, 'a', 'unrelated.test'), otherAccount = setupPage(5, 'b', 'one.example.test')
  let started, release
  const saving = new Promise(resolve => { started = resolve })
  first.store.flushStore = () => { started(); return new Promise(resolve => { release = resolve }) }
  const pending = first.start('work')
  const busy = { imported: 0, skipped: 0, issue: 'busy' }
  assert.deepEqual(await second.start('personal'), busy)
  assert.ok(!reads.includes('personal'))
  await saving
  assert.deepEqual(await sibling.start('sibling'), busy)
  assert.deepEqual(await second.start('personal'), busy)
  assert.equal((await unrelated.start('independent')).imported, 1)
  assert.equal((await otherAccount.start('other-account')).imported, 1)
  assert.deepEqual(written, ['work', 'independent', 'other-account'])
  release(); await pending
  assert.equal((await second.start('personal')).imported, 1)
  assert.equal(written.at(-1), 'personal')
})

test('读取较慢时其他子站不能抢先导入，不同注册域和独立托管站点仍可导入', async () => {
  let release
  const reads = [], writes = []
  const f = fixture({ chromeLogin: { async readChromeCookies(_url, profile) {
    reads.push(profile)
    if (profile === 'work') await new Promise(resolve => { release = resolve })
    return { cookies: [{}], skipped: 0 }
  } } })
  const owner = f.owner(1)
  const open = (tabId, hostname) => {
    const scope = { accountId: 'a', sessionId: 's', tabId }, url = 'https://' + hostname + '/'
    f.host.navigate(owner, scope, url)
    f.views.at(-1).webContents.session = { cookies: { set: async () => { writes.push(tabId) }, flushStore: async () => {} } }
    return profile => f.host.importChromeCookies(owner, scope, url, profile, pageDocument(owner, scope))
  }
  for (const [mail, calendar, independent] of [
    ['mail.example.co.uk', 'calendar.example.co.uk:8443', 'mail.other.co.uk'],
    ['mail.first.github.io', 'calendar.first.github.io', 'mail.second.github.io'],
  ]) {
    reads.length = writes.length = 0
    const first = open('mail', mail), second = open('calendar', calendar), third = open('independent', independent)
    const pending = first('work')
    assert.deepEqual(await second('personal'), { imported: 0, skipped: 0, issue: 'busy' })
    assert.deepEqual(reads, ['work'])
    assert.equal((await third('unrelated')).imported, 1)
    release(); await pending
    assert.deepEqual(writes, ['independent', 'mail'])
    assert.equal((await second('new-confirmation')).imported, 1)
    // 下组用例使用新标签，避免沿用前一组的视图替身。
    for (const tabId of ['mail', 'calendar', 'independent']) f.host.close(owner, { accountId: 'a', sessionId: 's', tabId })
  }
})

test('确认只对当前主文档有效：同址重载、离开再返回和迟到确认均不能接续写入', async () => {
  let finish, reads = 0, writes = 0
  const f = fixture({ chromeLogin: { readChromeCookies() { reads++; return new Promise(resolve => { finish = () => resolve({ cookies: [{}, {}], skipped: 0 }) }) } } })
  const owner = f.owner(1), scope = { accountId: 'a', sessionId: 's' }, url = 'https://example.test/login'
  f.host.navigate(owner, scope, url)
  const view = f.views[0]
  const start = id => f.host.importChromeCookies(owner, scope, url, 'chosen', id)
  const id = () => pageDocument(owner, scope)
  const old = id(), store = { set: async () => { writes++ }, flushStore: async () => {} }
  view.webContents.session = { cookies: store }
  const reading = start(old)
  f.host.navigate(owner, scope, 'https://other.test/')
  f.host.navigate(owner, scope, url)
  finish()
  await assert.rejects(reading, /invalid_browser_url/)
  assert.equal(writes, 0)
  await assert.rejects(start(old), /invalid_browser_url/)
  assert.equal(reads, 1, '迟到的旧确认不能读取配置')
  store.set = async () => {
    writes++
    view.listeners['did-start-navigation']({ isMainFrame: true, isSameDocument: false }, url)
    view.listeners['did-navigate']()
  }
  const writing = start(id()); finish()
  assert.deepEqual(await writing, { issue: 'interruptedAfterWrite', imported: 1, skipped: 1 })
  assert.equal(writes, 1)
  store.set = async () => { writes++ }
  const beforeCancel = id()
  view.listeners['did-start-navigation']({}, url, false, true)
  view.listeners['did-stop-loading']()
  assert.notEqual(id(), beforeCancel, '取消导航后只能使用新确认')
  await assert.rejects(start(beforeCancel), /invalid_browser_url/)
  const fresh = start(id())
  view.listeners['did-start-navigation']({}, 'https://frame.test/', false, false)
  view.listeners['did-navigate-in-page']({}, 'https://frame.test/#a', false)
  finish()
  assert.deepEqual(await fresh, { imported: 2, skipped: 0 }, '新确认可以写入，子框架变化不使主页面确认失效')
})

test('写入后换页或保存失败均报告已更改；未写入失败可安全重试', async () => {
  const url = 'https://example.test/form', f = fixture({ chromeLogin: { async readChromeCookies() { return { cookies: [{}, {}], skipped: 0 } } } })
  const owner = f.owner(1), scope = { accountId: 'a', sessionId: 's' }
  const start = () => f.host.importChromeCookies(owner, scope, url, 'work', pageDocument(owner, scope))
  f.host.navigate(owner, scope, url)
  const contents = f.views[0].webContents
  const store = { set: async () => { f.host.navigate(owner, scope, 'https://example.test/other') }, flushStore: async () => {} }
  contents.session = { cookies: store }
  assert.deepEqual(await start(), { issue: 'interruptedAfterWrite', imported: 1, skipped: 1 })
  f.host.navigate(owner, scope, url)
  store.set = async () => { throw Error('write') }
  assert.deepEqual(await start(), { imported: 0, skipped: 2 })
  store.set = async () => {}
  store.flushStore = async () => { throw Error('save') }
  assert.deepEqual(await start(), { issue: 'interruptedAfterWrite', imported: 2, skipped: 0 })
  store.flushStore = async () => {}
  assert.deepEqual(await start(), { imported: 2, skipped: 0 })
})

test('page links join the scoped tab strip and only foreground links from a visible page select it', () => {
  const f = fixture(), owner = f.owner(1), scope = { accountId: 'a', sessionId: 's' }
  f.host.navigate(owner, scope, 'https://example.test/form')
  f.host.show(owner, scope, bounds)
  const source = f.views[0], referrer = { url: source.url, policy: 'strict-origin-when-cross-origin' }
  const open = (disposition, path) => {
    const response = source.openWindow({ url: 'https://example.test/' + path, frameName: '_blank', features: '', disposition, referrer })
    assert.equal(response.action, 'allow')
    response.createWindow?.({})
    const event = owner.sent.filter(([name]) => name === 'workspace:browser:state').at(-1)[1]
    assert.equal(event.userOpened, true)
    assert.equal(event.accountId, scope.accountId)
    assert.equal(event.sessionId, scope.sessionId)
    assert.deepEqual(f.views.at(-1).loadOptions, { httpReferrer: referrer })
    assert.equal(f.views.at(-1).owner, undefined, 'the frontend owns mounting, never the window-open handler')
    return event
  }
  const first = open('foreground-tab', 'first')
  assert.equal(first.activate, true)
  assert.equal(f.host.restore(owner, scope).activeTabId, first.tabId)
  const second = open('background-tab', 'second')
  assert.equal(second.activate, false)
  assert.equal(f.host.restore(owner, scope).activeTabId, first.tabId)
  f.host.hide(owner, scope)
  assert.equal(open('foreground-tab', 'hidden').activate, false)
  assert.equal(source.url, 'https://example.test/form', 'opening links must preserve the original page')
  assert.deepEqual(f.host.restore(owner, { ...scope, sessionId: 'other' }).tabs, [])
  assert.deepEqual(f.host.restore(f.owner(2), scope).tabs, [])
  assert.equal(f.host.restore(owner, scope).tabs.length, 4)
  assert.ok(f.host.restore(owner, scope).tabs.every(tab => tab.activate === undefined), 'selection is a one-shot notification')
  f.host.release()
})

test('legacy pages preserve native window creation instead of replacing opener requests with independent URL loads', () => {
  const f = fixture({ legacy: true }), owner = f.owner(1), scope = { accountId: 'a', sessionId: 's' }
  f.host.navigate(owner, scope, 'https://example.test/form')
  for (const disposition of ['foreground-tab', 'background-tab']) {
    const response = f.views[0].openWindow({ url: 'https://example.test/login', frameName: '', features: '', disposition, referrer: { url: '', policy: 'default' } })
    assert.equal(response.action, 'allow')
    assert.equal(response.createWindow, undefined)
    assert.equal(response.overrideBrowserWindowOptions.show, false)
  }
  assert.equal(f.views.length, 1, 'fallback must not issue a second navigation in a separate WebContents')
  f.host.release()
})

test('a page that closes itself is removed, persisted and announced once; later release and stale destruction are harmless', () => {
  const saved = []
  const f = fixture({ saveWorkspace: (_scope, state) => saved.push(state) }), owner = f.owner(1), scope = { accountId: 'a', sessionId: 's' }
  f.host.openTab(owner, scope, 'https://example.test/form')
  const target = { ...scope, tabId: 'tab-child' }
  f.host.openTab(owner, target, 'https://example.test/child')
  const child = f.views[1]
  f.host.show(owner, target, bounds)
  child.closeFromPage()
  assert.equal(child.owner, undefined, 'the native view is detached even after its WebContents getter is empty')
  assert.equal(f.host.has(owner, target), false)
  assert.deepEqual(saved.at(-1).tabs.map(tab => tab.id), ['main'])
  const closed = () => owner.sent.filter(([channel, state]) => channel === 'workspace:browser:state' && state.closed)
  assert.equal(closed().length, 1)
  assert.equal(closed()[0][1].tabId, target.tabId)
  f.host.close(owner, target)
  assert.equal(closed().length, 1)
  f.host.openTab(owner, target, 'https://example.test/reopened')
  child.listeners.destroyed()
  assert.equal(f.host.has(owner, target), true, 'an old destruction event must not remove a replacement with the same key')
  f.host.release()
  f.host.release()
  assert.equal(closed().length, 1, 'shutdown preserves workspace records instead of notifying user-initiated closure')
  assert.equal(saved.at(-1).tabs.length, 2)
})

test('named windows, login features, blank initial pages and POST forms retain native popup semantics', () => {
  const f = fixture(), owner = f.owner(1), scope = { accountId: 'a', sessionId: 's' }
  f.host.navigate(owner, scope, 'https://example.test/form')
  const base = { url: 'https://example.test/login', frameName: '_blank', features: '', disposition: 'foreground-tab', referrer: { url: '', policy: 'default' } }
  for (const details of [{ frameName: 'login' }, { features: 'width=400,height=300' }, { url: 'about:blank' }, { postBody: { data: [] } }, { disposition: 'new-window' }]) {
    const response = f.views[0].openWindow({ ...base, ...details })
    assert.equal(response.action, 'allow')
    assert.equal(response.createWindow, undefined)
    assert.equal(response.overrideBrowserWindowOptions.show, false)
  }
  assert.equal(f.views[0].openWindow({ ...base, url: 'javascript:alert(1)' }).action, 'deny')
  assert.equal(f.views.length, 1)
  f.host.release()
})

test('one page that never finishes loading cannot indefinitely block workspace discovery', { timeout: 8000 }, async () => {
  const f = fixture(), owner = f.owner(1), scope = { accountId: 'account-a', sessionId: 'session-a' }
  f.host.navigate(owner, scope, 'https://example.test/ready')
  f.views[0].webContents.loadURL = () => new Promise(() => {})
  f.host.navigate(owner, scope, 'https://example.test/stalled')
  await f.host.ready(owner, scope)
  assert.equal(f.host.has(owner, scope), true)
  assert.equal(owner.focusCalls, 0)
  f.host.release()
})

test('automation discovers background and user-opened HTTP pages in the exact account and session, without creating or showing views', () => {
  const f = fixture(), owner = f.owner(1)
  const scope = { accountId: 'account-a', sessionId: 'session-a' }
  assert.deepEqual(f.host.automationPages(scope), [])
  assert.equal(f.views.length, 0)
  f.host.navigate(owner, scope, 'https://example.com/current')
  assert.equal(f.host.automationPages(scope).length, 1, 'background navigation exposes a page without showing it')
  assert.deepEqual(f.views[0].bounds, { x: 0, y: 0, width: 1200, height: 800 }, 'an unmounted background page still needs a usable viewport')
  assert.equal(f.views[0].owner, undefined, 'sizing a background page must not attach it')
  f.host.show(owner, scope, bounds)
  assert.equal(f.host.automationPages(scope)[0].contents, f.views[0].webContents)
  assert.equal(f.host.automationPages(scope)[0].active, true)
  assert.deepEqual(f.host.automationPages({ ...scope, sessionId: 'other' }), [])
  assert.deepEqual(f.host.automationPages({ ...scope, accountId: 'other' }), [])
  f.host.navigate(owner, { ...scope, tabId: 'agent-background' }, 'https://example.com/research')
  assert.equal(f.host.automationPages(scope).length, 2)
  f.host.hide(owner, scope)
  const focusCalls = owner.focusCalls
  assert.equal(f.host.automationPages(scope)[0].active, false, 'closing the panel preserves the authorized page')
  assert.equal(owner.focusCalls, focusCalls)
  assert.equal(f.views[0].visible, false)
  f.host.close(owner, scope)
  assert.equal(f.host.automationPages(scope).length, 1)
  assert.equal(f.host.automationPages(scope)[0].tabId, 'agent-background')
})

test('restoration reads the original pages and selected tab without navigating, attaching or focusing', async () => {
  const f = fixture(), owner = f.owner(1), other = f.owner(2)
  const scope = { accountId: 'a', sessionId: 's' }
  assert.deepEqual(f.host.restore(owner, scope), { tabs: [], activeTabId: 'main' })
  assert.equal(f.views.length, 0)
  f.host.navigate(owner, scope, 'https://example.com/admin', 17)
  f.host.show(owner, scope, bounds)
  f.host.navigate(owner, scope, 'https://example.com/admin/unsaved-form')
  f.host.navigate(owner, { ...scope, tabId: 'tab-second' }, 'about:blank')
  f.host.show(owner, { ...scope, tabId: 'tab-second' }, bounds)
  f.host.hide(owner, { ...scope, tabId: 'tab-second' })
  f.host.navigate(owner, { ...scope, tabId: 'agent-background' }, 'https://example.com/research')
  f.host.navigate(other, scope, 'https://example.com/other-window')
  f.host.show(other, scope, bounds)
  await new Promise(resolve => setImmediate(resolve))
  const before = { views: f.views.length, focus: owner.focusCalls, shown: f.views.map(view => view.visible) }
  const restored = f.host.restore(owner, scope)
  assert.equal(restored.activeTabId, 'tab-second')
  assert.deepEqual(restored.tabs.map(tab => tab.tabId), ['main', 'tab-second'])
  assert.equal(restored.tabs[0].url, 'https://example.com/admin/unsaved-form')
  assert.deepEqual(restored.tabs[0].navigation, { id: 17, url: 'https://example.com/admin' })
  restored.tabs[0].navigation.id = 999
  assert.equal(f.host.restore(owner, scope).tabs[0].navigation.id, 17)
  assert.deepEqual(f.host.restore(owner, { ...scope, sessionId: 'other-session' }).tabs, [])
  assert.deepEqual(f.host.restore(owner, { ...scope, accountId: 'other-account' }).tabs, [])
  assert.deepEqual({ views: f.views.length, focus: owner.focusCalls, shown: f.views.map(view => view.visible) }, before)
  f.host.close(owner, { ...scope, tabId: 'tab-second' })
  assert.equal(f.host.restore(owner, scope).activeTabId, 'main')
})

test('restart restores persisted tabs, selection and background pages without focusing or replaying form actions', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-pages-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { BrowserWorkspaceStore } = loadModule(join(desktop, 'browser/workspace-state.ts'), { '@monkeyai/host-bridge': bridge })
  const store = new BrowserWorkspaceStore(account => join(root, account))
  const options = { readWorkspace: scope => store.read(scope), saveWorkspace: (scope, state) => store.write(scope, state), removeWorkspace: scope => store.remove(scope) }
  const scope = { accountId: 'account-a', sessionId: 'session-a' }
  const f = fixture(options), owner = f.owner(1)
  f.host.navigate(owner, scope, 'https://example.com/editor', 17)
  f.host.show(owner, scope, bounds)
  f.host.navigate(owner, { ...scope, tabId: 'tab-second' }, 'https://example.com/list')
  f.host.show(owner, { ...scope, tabId: 'tab-second' }, bounds)
  f.host.navigate(owner, { ...scope, tabId: 'agent-background' }, 'https://example.com/research')
  f.host.release()
  const restarted = fixture(options), next = restarted.owner(2)
  const state = restarted.host.restore(next, scope)
  assert.deepEqual(state.tabs.map(tab => tab.url), ['https://example.com/editor', 'https://example.com/list'])
  assert.equal(state.activeTabId, 'tab-second')
  assert.deepEqual(state.tabs[0].navigation, { id: 17, url: 'https://example.com/editor' })
  await restarted.host.ready(next, scope)
  assert.equal(restarted.host.automationPages(scope).length, 3)
  assert.ok(restarted.views.every(view => view.visible !== true && !view.owner))
  assert.equal(next.focusCalls, 0)
  assert.ok(restarted.views.every(view => view.options.webPreferences.partition === 'persist:monkeyai-browser-account-a'))
  restarted.host.restore(next, scope)
  assert.equal(restarted.views.length, 3, 'restoring the UI again never recreates or reloads a live form')
  assert.equal(restarted.host.restore(next, { ...scope, sessionId: 'other' }).tabs.length, 0)
  assert.equal(restarted.host.restore(next, { ...scope, accountId: 'other' }).tabs.length, 0)
  restarted.host.close(next, { ...scope, tabId: 'tab-second' })
  restarted.host.release()
  const third = fixture(options), thirdOwner = third.owner(3)
  assert.equal(third.host.restore(thirdOwner, scope).tabs.length, 1, 'closed tabs stay closed after restart')
  third.host.forgetSession(scope.accountId, scope.sessionId)
  assert.equal(store.read(scope), undefined, 'deleting the conversation also forgets its saved pages')
  store.write(scope, { tabs: [{ id: 'late', url: 'https://example.com/late', title: '', userOpened: true }], activeTabId: 'late' })
  assert.equal(new BrowserWorkspaceStore(account => join(root, account)).read(scope), undefined, 'a late navigation cannot recreate saved pages after deletion')
  const fourth = fixture(options)
  assert.deepEqual(fourth.host.restore(fourth.owner(4), scope).tabs, [])
})

test('damaged page records do not prevent opening the browser', t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-pages-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { BrowserWorkspaceStore } = loadModule(join(desktop, 'browser/workspace-state.ts'), { '@monkeyai/host-bridge': bridge })
  const store = new BrowserWorkspaceStore(account => join(root, account)), scope = { accountId: 'a', sessionId: 's' }
  store.write(scope, { tabs: [], activeTabId: 'main' })
  writeFileSync(join(root, 'a/browser/sessions/s/pages.json'), '{unfinished')
  const f = fixture({ readWorkspace: current => store.read(current) }), owner = f.owner(1)
  assert.deepEqual(f.host.restore(owner, scope).tabs, [])
  f.host.navigate(owner, scope, 'https://example.com/')
  assert.equal(f.host.automationPages(scope).length, 1)
})

test('a script navigation after the tool returns restores chat focus on native focus events', async () => {
  const f = fixture(), owner = f.owner(1), scope = { accountId: 'a', sessionId: 's' }
  f.host.navigate(owner, scope, 'https://example.com/current')
  f.host.show(owner, scope, bounds)
  await new Promise(resolve => setImmediate(resolve))
  const view = f.views[0]
  view.listeners['did-start-navigation']({ isMainFrame: true })
  view.webContents.focus()
  assert.equal(owner.webContents.isFocused(), false)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(owner.webContents.isFocused(), true, 'late native focus cannot steal keyboard input after a command returns')
})

test('a delayed load cannot focus an inactive window or override a newer explicit user click', async () => {
  const f = fixture(), owner = f.owner(1), scope = { accountId: 'a', sessionId: 's' }
  f.host.navigate(owner, scope, 'https://example.com/current')
  f.host.show(owner, scope, bounds)
  await new Promise(resolve => setImmediate(resolve))
  const view = f.views[0]
  let complete
  view.webContents.loadURL = () => new Promise(resolve => { complete = resolve })
  f.host.navigate(owner, scope, 'https://example.com/slow')
  view.webContents.focus()
  owner.setFocused(false)
  const before = owner.focusCalls
  complete()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(owner.focusCalls, before, 'neither focus events nor load completion can activate the inactive host')

  owner.setFocused(true)
  f.host.navigate(owner, scope, 'https://example.com/another-slow')
  view.listeners['before-mouse-event']({}, { type: 'mouseDown' })
  view.webContents.focus()
  complete()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(owner.webContents.isFocused(), false, 'the user explicitly clicked the page; old callbacks must not reclaim input')
})

test('a detached page with stale logical focus never refocuses the already active chat', async () => {
  const f = fixture(), owner = f.owner(1), scope = { accountId: 'a', sessionId: 's' }
  f.host.navigate(owner, scope, 'https://example.com/current')
  f.host.show(owner, scope, bounds)
  await new Promise(resolve => setImmediate(resolve))
  f.views[0].listeners['did-start-navigation']({ isMainFrame: true })
  f.host.hide(owner, scope)
  const before = owner.focusCalls
  f.views[0].webContents.focus()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(owner.webContents.isFocused(), true)
  assert.equal(owner.focusCalls, before, 'detached WebContents.isFocused can be true without owning the keyboard')
})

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
