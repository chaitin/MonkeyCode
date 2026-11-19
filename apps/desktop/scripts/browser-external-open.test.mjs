/**
 * [INPUT]: 依赖真实 BrowserHost、文件守卫、默认浏览器打开器及原生/进程替身。
 * [OUTPUT]: 验证当前页归属、HTML 范围、编码路径、启动前复核与跨平台默认浏览器派发。
 * [POS]: 外部打开安全回归；不实际打开浏览器，只写本测试创建的目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { modernPlatformFixture } from './modern-platform-fixture.mjs'

const require = createRequire(import.meta.url), ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
function loadModule(file, dependencies = {}, runtime = process) {
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', 'process', code)(id => id in dependencies ? dependencies[id] : createRequire(file)(id), module.exports, module, runtime)
  return module.exports
}
const bridge = loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/index.ts', import.meta.url)), {
  './browser-url.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/browser-url.ts', import.meta.url))),
  './hotkeys.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/hotkeys.ts', import.meta.url))),
})

function fixture(t, { beforeLaunch = async () => {}, failure } = {}) {
  const root = mkdtempSync(join(process.cwd(), '.browser-external-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const workspace = join(root, 'work'), outside = join(root, 'work-other')
  mkdirSync(workspace); mkdirSync(outside)
  const page = join(workspace, '中文 page.html'), secret = join(outside, 'secret.html')
  writeFileSync(page, '<h1>预览</h1>'); writeFileSync(secret, '<h1>范围之外</h1>')
  const views = [], opened = []
  class WebContentsView {
    constructor() {
      const listeners = {}
      this.webContents = {
        url: 'about:blank', destroyed: false, loads: 0,
        isDestroyed() { return this.destroyed }, isFocused: () => false,
        setWindowOpenHandler() {}, on(name, run) { listeners[name] = run },
        async loadURL(url) { this.url = url; this.loads++ },
        getURL() { return this.url }, getTitle: () => '预览', isLoading: () => false,
        close() { this.destroyed = true; listeners.destroyed?.() },
      }
      views.push(this)
    }
    setVisible() {} setBounds() {} setBorderRadius() {}
  }
  const session = { fromPartition: () => ({ on() {}, webRequest: { onBeforeRequest() {} } }) }
  const platform = modernPlatformFixture({ WebContentsView, session })
  const { BrowserHost } = loadModule(join(desktop, 'browser-host.ts'), {
    electron: { session }, '../platform': platform, '@monkeyai/host-bridge': bridge,
    './browser/annotation-markers': {}, './browser/annotations': { cancelBrowserAnnotation() {} },
    './browser/embedded-downloads': loadModule(join(desktop, 'browser/embedded-downloads.ts')),
    './browser/external-open.ts': { openBrowserPage() { assert.fail('测试不能实际唤起应用') } },
    './browser/popups': loadModule(join(desktop, 'browser/popups.ts'), { '@monkeyai/host-bridge': bridge }),
    './browser/permissions': { installBrowserPermissions() {} },
    './hotkeys': {}, './ui-scale': { followUiScale() {} }, './preview-page-turn': {},
    './chrome-login': {}, './dpapi': {}, './prefs': {}, './locale': {},
  })
  const owner = platform.registerWindow({
    id: 1, contentView: { addChildView() {}, removeChildView() {} },
    isDestroyed: () => false, isFocused: () => true,
    webContents: { isFocused: () => true, send() {} }, getContentSize: () => [1000, 800],
  })
  let scopeAlive = true, workspaceChecks = 0
  const host = new BrowserHost({
    workspace: async () => { workspaceChecks++; return workspace },
    openExternal: async (url, assertCurrent) => {
      await beforeLaunch()
      await assertCurrent()
      if (failure) throw failure
      opened.push(url)
    },
  })
  const scope = { accountId: 'account', sessionId: 'session', tabId: 'main' }
  const assertScope = () => { if (!scopeAlive) throw new Error('invalid_workspace_scope') }
  const url = pathToFileURL(page).href + '?v=1#preview'
  host.navigate(owner, scope, url)
  return { root, workspace, outside, page, secret, url, owner, scope, host, views, opened,
    get workspaceChecks() { return workspaceChecks },
    invalidate() { scopeAlive = false },
    open: (value = url, target = scope, win = owner) => host.openExternal(win, target, value, assertScope) }
}

test('当前 HTML 的中文、编码空格、查询与锚点原样交给系统浏览器', async t => {
  const f = fixture(t)
  await f.open()
  assert.deepEqual(f.opened, [pathToFileURL(realpathSync(f.page)).href + '?v=1#preview'])
  assert.equal(f.workspaceChecks, 2, '实际启动前必须重新核对文件范围')
  assert.equal(f.views[0].webContents.loads, 1, '外部打开不能重载原页面')
})

test('普通 HTTP(S) 不查询本地目录，未知协议在启动前拒绝', async t => {
  const f = fixture(t)
  for (const url of ['http://example.test/', 'https://example.test/']) {
    f.host.navigate(f.owner, f.scope, url)
    await f.open(url)
  }
  assert.deepEqual(f.opened, ['http://example.test/', 'https://example.test/'])
  assert.equal(f.workspaceChecks, 0)
  for (const url of ['about:blank', 'data:text/html,test', 'javascript:alert(1)', 'file://remote.test/share/a.html']) {
    f.views[0].webContents.url = url
    await assert.rejects(f.open(url))
  }
  assert.equal(f.opened.length, 2)
})

test('拒绝其他工作台、账号、会话、标签及与当前页面不匹配的地址', async t => {
  const f = fixture(t)
  for (const target of [
    { ...f.scope, accountId: 'other' }, { ...f.scope, sessionId: 'other' }, { ...f.scope, tabId: 'other' },
  ]) await assert.rejects(f.open(f.url, target))
  await assert.rejects(f.open(f.url, f.scope, { ...f.owner, id: 2 }))
  await assert.rejects(f.open(pathToFileURL(f.secret).href))
  assert.deepEqual(f.opened, [])
  assert.equal(f.workspaceChecks, 0)
})

test('越界 HTML、目录、缺失文件和危险文件类型不能外部打开', async t => {
  const f = fixture(t)
  const paths = [f.secret, f.workspace, join(f.workspace, 'missing.html')]
  for (const name of ['run.exe', 'shortcut.lnk', 'shortcut.url', 'run.command', 'script.js', 'app.desktop', 'image.svg']) {
    const file = join(f.workspace, name)
    writeFileSync(file, '<h1>伪装内容</h1>')
    paths.push(file)
  }
  for (const file of paths) {
    const url = pathToFileURL(file).href
    f.host.navigate(f.owner, f.scope, url)
    await assert.rejects(f.open(url), undefined, file)
  }
  assert.deepEqual(f.opened, [])
  const htm = join(f.workspace, 'page.HTM')
  writeFileSync(htm, '<h1>预览</h1>')
  const url = pathToFileURL(htm).href
  f.host.navigate(f.owner, f.scope, url)
  await f.open(url)
  assert.deepEqual(f.opened, [pathToFileURL(realpathSync(htm)).href])
})

test('符号链接按真实文件类型和范围复核，合法链接转交规范路径', async t => {
  const f = fixture(t), executable = join(f.workspace, 'run.exe')
  writeFileSync(executable, '不可执行')
  const safe = join(f.workspace, 'safe.html'), escaped = join(f.workspace, 'escaped.html'), disguised = join(f.workspace, 'disguised.html')
  try {
    symlinkSync(f.page, safe); symlinkSync(f.secret, escaped); symlinkSync(executable, disguised)
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') { t.skip('当前用户无符号链接权限'); return }
    throw error
  }
  for (const file of [escaped, disguised]) {
    const url = pathToFileURL(file).href
    f.host.navigate(f.owner, f.scope, url)
    await assert.rejects(f.open(url))
  }
  const url = pathToFileURL(safe).href
  f.host.navigate(f.owner, f.scope, url)
  await f.open(url)
  assert.deepEqual(f.opened, [pathToFileURL(realpathSync(f.page)).href])
})

for (const change of ['navigate', 'close', 'account', 'delete-file']) {
  test('默认浏览器查询期间失效时不启动：' + change, async t => {
    let f
    f = fixture(t, { beforeLaunch: async () => {
      if (change === 'navigate') f.host.navigate(f.owner, f.scope, 'https://example.test/')
      if (change === 'close') f.host.close(f.owner, f.scope)
      if (change === 'account') f.invalidate()
      if (change === 'delete-file') rmSync(f.page)
    } })
    await assert.rejects(f.open())
    assert.deepEqual(f.opened, [])
  })
}

test('系统启动失败向调用方报错，原生页面和已有地址不变', async t => {
  const f = fixture(t, { failure: new Error('打开失败') })
  await assert.rejects(f.open(), /打开失败/)
  assert.equal(f.host.has(f.owner, f.scope), true)
  assert.equal(f.views[0].webContents.getURL(), f.url)
  assert.equal(f.views[0].webContents.loads, 1)
})

function opener(platform, { fail, desktop = 'browser.desktop\n', invalid = false } = {}) {
  const calls = []
  const execFile = (command, args, options, done) => {
    calls.push([command, args, options])
    queueMicrotask(() => done(fail ? new Error('启动失败') : null, command === 'xdg-settings' ? desktop : '', ''))
  }
  execFile[Symbol.for('nodejs.util.promisify.custom')] = (...args) => new Promise((resolve, reject) => {
    execFile(...args, (error, stdout, stderr) => error ? reject(error) : resolve({ stdout, stderr }))
  })
  const spawn = (command, args, options) => {
    calls.push([command, args, options])
    const child = Object.assign(new EventEmitter(), { unref() { calls.push(['unref']) } })
    queueMicrotask(() => child.emit(fail ? 'error' : 'spawn', fail ? new Error('启动失败') : undefined))
    return child
  }
  const app = { async getApplicationInfoForProtocol(protocol) {
    calls.push(['protocol', protocol])
    return { path: invalid ? 'relative' : platform === 'win32' ? 'C:\\Program Files\\Browser\\browser.exe' : '/Applications/Default Browser.app' }
  } }
  const shell = { async openExternal(url) { calls.push(['shell', url]); if (fail) throw new Error('启动失败') } }
  const { openBrowserPage } = loadModule(join(desktopRoot, 'browser/external-open.ts'), {
    'node:child_process': { execFile, spawn }, ...(platform === 'win32' ? { 'node:path': win32 } : {}),
  }, { platform })
  return { calls, open: (url, guard = async () => {}) => openBrowserPage(url, guard, app, shell) }
}
const desktopRoot = desktop
const localUrl = 'file:///tmp/space%20page.html?view=1#preview'
for (const platform of ['darwin', 'win32', 'linux']) {
  test(platform + '：本地页用默认浏览器而非文件关联打开，参数不经 shell', async () => {
    const f = opener(platform)
    await f.open(localUrl)
    if (platform === 'darwin') assert.deepEqual(f.calls.at(-1).slice(0, 2), ['/usr/bin/open', ['-a', '/Applications/Default Browser.app', localUrl]])
    if (platform === 'win32') {
      assert.deepEqual(f.calls[1].slice(0, 2), ['C:\\Program Files\\Browser\\browser.exe', [localUrl]])
      assert.equal(f.calls[1][2].detached, true)
      assert.deepEqual(f.calls.at(-1), ['unref'])
    }
    if (platform === 'linux') assert.deepEqual(f.calls.at(-1).slice(0, 2), ['gtk-launch', ['browser.desktop', localUrl]])
    assert.equal(f.calls.some(call => call[0] === 'shell'), false)
    for (const call of f.calls.filter(call => call.length === 3)) assert.equal(call[2].shell, undefined)
    for (const protocol of ['http:', 'https:']) {
      const url = protocol + '//example.test/'
      const before = f.calls.length
      await f.open(url)
      assert.deepEqual(f.calls.slice(before), [['shell', url]])
    }
  })

  test(platform + '：默认应用查询后复核范围，启动失败不会伪报成功', async () => {
    const f = opener(platform)
    await assert.rejects(f.open(localUrl, async () => { throw new Error('请求失效') }), /请求失效/)
    assert.equal(f.calls.some(call => ['/usr/bin/open', 'gtk-launch', 'C:\\Program Files\\Browser\\browser.exe'].includes(call[0])), false)
    await assert.rejects(opener(platform, { fail: true }).open(localUrl), /启动失败/)
  })
}

test('拒绝缺失的默认浏览器和非法 desktop 登记，不回退文件关联', async () => {
  await assert.rejects(opener('darwin', { invalid: true }).open(localUrl))
  await assert.rejects(opener('linux', { desktop: '../evil.desktop' }).open(localUrl))
  await assert.rejects(opener('linux', { desktop: '-evil.desktop' }).open(localUrl))
})
